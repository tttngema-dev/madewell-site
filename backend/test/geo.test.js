import test from 'node:test'; import assert from 'node:assert/strict';
import { isPrivateIp, geoFromHeaders, normalizeGeo, placeLabel, lookupGeo, clientIp, cityLabel } from '../src/lib/geo.js';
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

test('the visitor address is read from the proxy headers, not the data centre in front of the server', () => {
  assert.equal(clientIp({ headers: { 'cf-connecting-ip': '41.13.5.9' }, ip: '172.70.1.1' }), '41.13.5.9');
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '10.0.0.4, 105.186.7.7, 162.158.1.1' }, ip: '162.158.1.1' }), '105.186.7.7');
  assert.equal(clientIp({ headers: {}, ip: '::ffff:41.1.1.1' }), '41.1.1.1');
});
test('places are shown by city first', () => {
  assert.equal(cityLabel('South Africa', 'Gauteng', 'Johannesburg'), 'Johannesburg, Gauteng');
  assert.equal(cityLabel('United States', 'Virginia', 'Ashburn'), 'Ashburn, Virginia · United States');
  assert.equal(cityLabel('South Africa', 'Gauteng', ''), 'Gauteng');
  assert.equal(cityLabel('', '', ''), 'Unknown');
});
test('a second service is asked when the first gives no city', async () => {
  const seen = [];
  const f = async (u) => { seen.push(u); return u.includes('ipwho') ? { ok: true, json: async () => ({ success: true, country: 'South Africa', country_code: 'ZA', region: 'Gauteng', city: '' }) } : { ok: true, json: async () => ({ country_name: 'South Africa', country_code: 'ZA', region: 'Gauteng', city: 'Pretoria' }) }; };
  const g = await lookupGeo('105.1.1.1', {}, f);
  assert.equal(g.city, 'Pretoria'); assert.equal(seen.length, 2);
});
