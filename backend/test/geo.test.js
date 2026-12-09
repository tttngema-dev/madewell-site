import test from 'node:test'; import assert from 'node:assert/strict';
import { isPrivateIp, geoFromHeaders, normalizeGeo, placeLabel, lookupGeo } from '../src/lib/geo.js';
test('private and local addresses are never looked up', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.9', '172.20.0.1', '::1', '::ffff:10.0.0.1', '']) assert.equal(isPrivateIp(ip), true, ip);
  assert.equal(isPrivateIp('41.13.200.5'), false);
});
test('a country header from the host is understood', () => {
  const g = geoFromHeaders({ 'cf-ipcountry': 'za' });
  assert.equal(g.country_code, 'ZA'); assert.equal(g.country, 'South Africa');
  assert.equal(geoFromHeaders({ 'cf-ipcountry': 'XX' }), null);
  assert.equal(geoFromHeaders({}), null);
});
test('lookup replies are cleaned up', () => {
  assert.deepEqual(normalizeGeo({ success: true, country: 'South Africa', country_code: 'ZA', region: 'KwaZulu-Natal', city: 'Durban' }), { country_code: 'ZA', country: 'South Africa', region: 'KwaZulu-Natal', city: 'Durban' });
  assert.equal(normalizeGeo({ success: false }), null);
  assert.equal(normalizeGeo(null), null);
});
test('place label skips blanks and repeats', () => {
  assert.equal(placeLabel('South Africa', 'Gauteng', 'Johannesburg'), 'South Africa · Gauteng · Johannesburg');
  assert.equal(placeLabel('Singapore', 'Singapore', 'Singapore'), 'Singapore');
  assert.equal(placeLabel('', '', ''), 'Unknown');
});
test('lookup uses the service once per address and survives failure', async () => {
  let calls = 0;
  const ok = async () => { calls++; return { ok: true, json: async () => ({ success: true, country: 'South Africa', country_code: 'ZA', region: 'Gauteng', city: 'Pretoria' }) }; };
  const a = await lookupGeo('41.1.1.1', {}, ok), b = await lookupGeo('41.1.1.1', {}, ok);
  assert.equal(a.city, 'Pretoria'); assert.equal(b.city, 'Pretoria'); assert.equal(calls, 1);
  const bad = async () => { throw new Error('down'); };
  assert.equal(await lookupGeo('41.2.2.2', {}, bad), null);
});
