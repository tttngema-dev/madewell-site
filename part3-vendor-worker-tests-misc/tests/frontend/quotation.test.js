const test = require('node:test'); const assert = require('node:assert/strict');
global.document = { currentScript: null };
const { MWQuote: Q } = (() => { global.window = undefined; require('../../frontend/quotation.js'); return globalThis; })();
test('rand formats cents', () => { assert.equal(Q.rand(345000), 'R 3 450.00'); assert.equal(Q.rand(5), 'R 0.05'); assert.equal(Q.rand(123456789), 'R 1 234 567.89'); });
test('totals with and without VAT', () => {
  const items = [{ description: 'A', qty: '3', price: '1000' }, { description: 'B', qty: '', price: '99,50' }, { description: '', qty: '1', price: '' }];
  const a = Q.totals(items, false); assert.equal(a.lines.length, 2); assert.equal(a.total, 300000 + 9950);
  const b = Q.totals(items, true); assert.equal(b.vat, Math.round(309950 * 0.15)); assert.equal(b.total, b.sub + b.vat);
});
test('bad numbers become zero, never NaN', () => { assert.equal(Q.toCents('abc'), 0); assert.equal(Q.toCents('-5'), 0); assert.equal(Q.toQty('0'), 0); });
test('safeText replaces letters a standard font cannot draw', () => {
  const font = { encodeText: (c) => { if (c.charCodeAt(0) > 255) throw new Error('x'); } };
  assert.equal(Q.safeText(font, 'Café “X” Š'), 'Café "X" ?');
});
