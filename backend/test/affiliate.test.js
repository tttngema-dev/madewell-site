import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCode, commissionFor, viewStatus, totals, canAttribute, payoutDue, MIN_PAYOUT_CENTS } from '../src/lib/affiliate.js';

const D = 864e5, t0 = Date.parse('2026-12-01T10:00:00Z');
test('codes are upper case letters and digits, 4-20 long', () => {
  assert.equal(normalizeCode(' tenderwithsam '), 'TENDERWITHSAM');
  assert.equal(normalizeCode('MADEWELL50'), 'MADEWELL50');
  for (const bad of ['abc', 'has space', 'bad-code', 'x'.repeat(21), '', null, 'émile1']) assert.equal(normalizeCode(bad), null, String(bad));
});
test('first R199 payment earns a flat R150, payable after 14 days', () => {
  const c = commissionFor({ grossRand: 199, paidAt: t0, firstPaidAt: t0 });
  assert.equal(c.eligible, true); assert.equal(c.cents, 15000); assert.equal(c.grossCents, 19900);
  assert.equal(c.eligibleAt, new Date(t0 + 14 * D).toISOString());
});
test('later monthly payments earn nothing (only the first 30 days count)', () => {
  assert.equal(commissionFor({ grossRand: 199, paidAt: t0 + 31 * D, firstPaidAt: t0 }).eligible, false);
  assert.equal(commissionFor({ grossRand: 199, paidAt: t0 + 30 * D, firstPaidAt: t0 }).eligible, false);
  assert.equal(commissionFor({ grossRand: 199, paidAt: t0 + 29 * D, firstPaidAt: t0 }).eligible, true);
});
test('flat amount: never more than the customer paid, bad amounts earn nothing', () => {
  assert.equal(commissionFor({ grossRand: 199.01, paidAt: t0 }).cents, 15000);
  assert.equal(commissionFor({ grossRand: 100, paidAt: t0 }).cents, 10000);
  assert.equal(commissionFor({ grossRand: 0, paidAt: t0 }).eligible, false);
  assert.equal(commissionFor({ grossRand: 'x', paidAt: t0 }).eligible, false);
});
test('commission statuses: pending, approved, paid, reversed', () => {
  const c = { status: 'pending', eligible_at: new Date(t0 + 14 * D).toISOString(), commission_cents: 15000 };
  assert.equal(viewStatus(c, t0 + 13 * D), 'pending'); assert.equal(viewStatus(c, t0 + 14 * D), 'approved');
  assert.equal(viewStatus({ ...c, status: 'paid' }, t0), 'paid'); assert.equal(viewStatus({ ...c, status: 'reversed' }, t0 + 99 * D), 'reversed');
  const sum = totals([c, { ...c, status: 'paid' }, { ...c, status: 'reversed' }], t0 + 20 * D);
  assert.deepEqual(sum, { pending: 0, approved: 15000, paid: 15000, reversed: 15000, earned: 30000 });
});
test('attribution rules: one creator per customer, no own code, no claiming paying customers, approved creators only', () => {
  const aff = { user_id: 'a', status: 'approved', email: 'creator@x.co.za' }, user = { id: 'u', email: 'buyer@x.co.za' };
  assert.deepEqual(canAttribute({ affiliate: aff, user }), { ok: true });
  assert.equal(canAttribute({ affiliate: aff, user, alreadyReferred: true }).reason, 'already_referred');
  assert.equal(canAttribute({ affiliate: aff, user: { id: 'a', email: 'q@x.co.za' } }).reason, 'own_code');
  assert.equal(canAttribute({ affiliate: aff, user: { id: 'z', email: 'CREATOR@x.co.za' } }).reason, 'own_code');
  assert.equal(canAttribute({ affiliate: aff, user, hasPaid: true }).reason, 'already_paid');
  assert.equal(canAttribute({ affiliate: { ...aff, status: 'pending' }, user }).reason, 'unknown_code');
  assert.equal(canAttribute({ affiliate: null, user }).reason, 'unknown_code');
});
test('payouts need R200 of approved commission', () => {
  const mk = (id, over = {}) => ({ id, status: 'pending', eligible_at: new Date(t0).toISOString(), commission_cents: 15000, ...over });
  const now = t0 + D;
  assert.equal(payoutDue([mk(1)], now).ok, false); // R150 alone is below the R200 minimum
  const two = payoutDue([mk(1), mk(2), mk(3, { status: 'reversed' }), mk(4, { eligible_at: new Date(t0 + 9 * D).toISOString() })], now);
  assert.deepEqual([two.ids, two.cents, two.ok], [[1, 2], 30000, true]);   // two subscribers = R300, over the R200 minimum
});
import { cleanPayout, readPayout } from '../src/lib/affiliate.js';
test('bank details: blank is fine, partly filled is not, numbers are tidied', () => {
  assert.deepEqual(cleanPayout({}), { ok: true, value: null });
  assert.match(cleanPayout({ bank: 'FNB' }).error, /account holder/);
  assert.match(cleanPayout({ holder: 'S Smith', account: '123' }).error, /choose or type your bank/);
  assert.match(cleanPayout({ holder: 'S Smith', bank: 'FNB', account: '12ab' }).error, /digits only/);
  const ok = cleanPayout({ holder: ' S  Smith ', bank: 'FNB', account: '6200 1234-567', type: 'Savings', branch: '250 655' });
  assert.equal(ok.ok, true);
  assert.deepEqual(readPayout(ok.value), { holder: 'S Smith', bank: 'FNB', account: '62001234567', type: 'Savings', branch: '250655' });
  assert.equal(cleanPayout({ holder: 'a', bank: 'b', account: '12345', type: 'Weird' }).ok, true);
  assert.equal(readPayout(cleanPayout({ holder: 'a', bank: 'b', account: '12345', type: 'Weird' }).value).type, '');
  assert.deepEqual(readPayout('FNB 123 old text'), { legacy: 'FNB 123 old text' });
  assert.equal(readPayout(null), null);
});
