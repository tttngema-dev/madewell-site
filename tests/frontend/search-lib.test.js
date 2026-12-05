const test = require('node:test'); const assert = require('node:assert/strict');
const S = require('../../frontend/search-lib.js');
const now = Date.parse('2026-12-05T10:00:00+02:00');

test('URL round trip keeps every filter', () => {
  const st = S.fromParams('?q=cleaning&province=Gauteng&status=open&briefing=compulsory&closing=week&hasDocs=1&minValue=1000000&cidb=5&sort=closing&page=3');
  assert.equal(st.province, 'Gauteng'); assert.equal(st.page, 3);
  const back = S.fromParams('?' + S.toParams(st).toString());
  assert.deepEqual(back, st);
});
test('plain search gives a short URL', () => assert.equal(S.toParams({ q: 'roads' }).toString(), 'q=roads'));
test('hostile URL values fall back to defaults', () => {
  const st = S.fromParams('?status=<script>&province=Narnia&page=-9&cidb=99&closeFrom=lol&sort=drop');
  assert.equal(st.status, 'all'); assert.equal(st.province, ''); assert.equal(st.page, 1); assert.equal(st.cidb, ''); assert.equal(st.closeFrom, ''); assert.equal(st.sort, 'recommended');
});
test('relative closing turns into real dates for the server', () => {
  const p = S.toApi({ closing: 'week' }, now);
  assert.equal(p.get('closeFrom'), '2026-12-05'); assert.equal(p.get('closeTo'), '2026-12-12');
  assert.equal(S.toApi({ published: '7d' }, now).get('pubFrom'), '2026-11-28');
});
test('chips list each active filter and clear resets it', () => {
  const st = S.fromParams('?q=x&province=Limpopo&hasDocs=1');
  const c = S.chips(st); assert.deepEqual(c.map((x) => x.key), ['q', 'province', 'hasDocs']);
  const next = Object.assign({}, st, c[1].clear); assert.equal(next.province, '');
});
test('natural: keyword + province + closing', () => {
  const r = S.parseNatural('cleaning tenders in Gauteng closing this week');
  assert.equal(r.q, 'cleaning'); assert.equal(r.filters.province, 'Gauteng'); assert.equal(r.filters.closing, 'week');
});
test('natural: compulsory briefing, value and CIDB', () => {
  const r = S.parseNatural('construction with compulsory briefing over R1m CIDB 5');
  assert.equal(r.q, 'construction'); assert.equal(r.filters.briefing, 'compulsory'); assert.equal(r.filters.minValue, '1000000'); assert.equal(r.filters.cidb, '5');
});
test('natural: north west is not west, kzn works', () => {
  assert.equal(S.parseNatural('roads north west').filters.province, 'North West');
  assert.equal(S.parseNatural('security kzn').filters.province, 'KwaZulu-Natal');
});
test('natural: plain keywords are left alone and nothing is invented', () => {
  const r = S.parseNatural('security guarding services'); assert.deepEqual(r.filters, {}); assert.equal(r.q, 'security guarding services'); assert.equal(r.recognised.length, 0);
});
test('natural: a tiny number is not a value filter', () => assert.deepEqual(S.parseNatural('over 5 schools').filters, {}));
