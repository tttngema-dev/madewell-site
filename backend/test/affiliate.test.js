import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCode, commissionFor, viewStatus, totals, canAttribute, payoutDue, MIN_PAYOUT_CENTS } from '../src/lib/affiliate.js';

const D = 864e5, t0 = Date.parse('2026-12-01T10:00:00Z');
test('codes are upper case letters and digits, 4-20 long', () => {
  assert.equal(normalizeCode(' tenderwithsam '), 'TENDERWITHSAM');
  assert.equal(normalizeCode('MADEWELL50'), 'MADEWELL50');
  for (const bad of ['abc', 'has space', 'bad-code', 'x'.repeat(21), '', null, 'émile1']) assert.equal(normalizeCode(bad), null, String(bad));
});
test('first R199 payment earns R99.50, payable after 14 days', () => {
  const c = commissionFor({ grossRand: 199, paidAt: t0, firstPaidAt: t0 });
  assert.equal(c.eligible, true); assert.equal(c.cents, 9950); assert.equal(c.grossCents, 19900);
  assert.equal(c.eligibleAt, new Date(t0 + 14 * D).toISOString());
});
test('later monthly payments earn nothing (only the first 30 days count)', () => {
  assert.equal(commissionFor({ grossRand: 199, paidAt: t0 + 31 * D, firstPaidAt: t0 }).eligible, false);
  assert.equal(commissionFor({ grossRand: 199, paidAt: t0 + 30 * D, firstPaidAt: t0 }).eligible, false);
  assert.equal(commissionFor({ grossRand: 199, paidAt: t0 + 29 * D, firstPaidAt: t0 }).eligible, true);
});
test('odd amounts round down, bad amounts earn nothing', () => {
  assert.equal(commissionFor({ grossRand: 199.01, paidAt: t0 }).cents, 9950);
  assert.equal(commissionFor({ grossRand: 0, paidAt: t0 }).eligible, false);
  assert.equal(commissionFor({ grossRand: 'x', paidAt: t0 }).eligible, false);
});
test('commission statuses: pending, approved, paid, reversed', () => {
  const c = { status: 'pending', eligible_at: new Date(t0 + 14 * D).toISOString(), commission_cents: 9950 };
  assert.equal(viewStatus(c, t0 + 13 * D), 'pending'); assert.equal(viewStatus(c, t0 + 14 * D), 'approved');
  assert.equal(viewStatus({ ...c, status: 'paid' }, t0), 'paid'); assert.equal(viewStatus({ ...c, status: 'reversed' }, t0 + 99 * D), 'reversed');
  const sum = totals([c, { ...c, status: 'paid' }, { ...c, status: 'reversed' }], t0 + 20 * D);
  assert.deepEqual(sum, { pending: 0, approved: 9950, paid: 9950, reversed: 9950, earned: 19900 });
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
  const mk = (id, over = {}) => ({ id, status: 'pending', eligible_at: new Date(t0).toISOString(), commission_cents: 9950, ...over });
  const now = t0 + D;
  assert.equal(payoutDue([mk(1)], now).ok, false);
  const two = payoutDue([mk(1), mk(2), mk(3, { status: 'reversed' }), mk(4, { eligible_at: new Date(t0 + 9 * D).toISOString() })], now);
  assert.deepEqual([two.ids, two.cents, two.ok], [[1, 2], 19900, false]);   // R199 is still below the R200 minimum
  const three = payoutDue([mk(1), mk(2), mk(5)], now);
  assert.equal(three.ok, true); assert.ok(three.cents >= MIN_PAYOUT_CENTS);
});
