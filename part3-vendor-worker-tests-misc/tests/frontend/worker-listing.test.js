// Tests for the plain-HTML tender lists the Worker writes into /tenders and the province/category pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { listingCard, listingPreview, handleSeoListPage, tenderPath } from '../../worker/index.js';

const t = { ocid: 'ocds-9t57fa-1001', id: 'RFQ 123/2026', title: 'Supply of <b>cleaning</b> services', buyer: 'City of Johannesburg', province: 'Gauteng', category: 'services', closingDate: new Date(Date.now() + 5 * 864e5).toISOString(), status: 'open', description: 'Cleaning of municipal buildings.', documentCount: 2 };

test('list card has title, department, description and closing date as real HTML, linking to the tender page', () => {
  const h = listingCard(t);
  assert.match(h, /<a class="card-link" href="\/tender\/supply-of-b-cleaning-b-services--ocds-9t57fa-1001">Supply of &lt;b&gt;cleaning&lt;\/b&gt; services<\/a>/);
  assert.match(h, /City of Johannesburg/); assert.match(h, /Cleaning of municipal buildings\./); assert.match(h, /Closes in 5 days/); assert.match(h, /2 documents/);
  assert.ok(!/<b>cleaning/.test(h), 'tender text must be escaped');
  assert.equal(tenderPath(t), '/tender/supply-of-b-cleaning-b-services--ocds-9t57fa-1001');
});
test('closed and undated tenders are labelled honestly', () => {
  assert.match(listingCard({ ...t, status: 'closed' }), /Closed/);
  assert.match(listingCard({ ...t, closingDate: null }), /No closing date listed/);
  assert.match(listingPreview({ ...t, closingDate: null }), /No closing date listed/);
});
test('province page: the empty live list is filled with links and the count line', async () => {
  const page = '<html><p id="live-count" aria-live="polite">Loading the latest tenders&hellip;</p><div id="live-list" data-live="province=Gauteng"></div></html>';
  const env = { ASSETS: { fetch: async () => new Response(page, { headers: { 'content-type': 'text/html' } }) } };
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, openCount: 1234, items: [t] }), { headers: { 'content-type': 'application/json' } });
  const res = await handleSeoListPage(new Request('https://madewelll.co.za/tenders-in-gauteng'), new URL('https://madewelll.co.za/tenders-in-gauteng'), env, {});
  const out = await res.text();
  assert.match(out, /<a class="t-prev" href="\/tender\/supply-of-b-cleaning-b-services--ocds-9t57fa-1001">/);
  assert.match(out, /1[\s ]234 open tenders right now\. The latest:/);
  assert.ok(!/Loading the latest tenders/.test(out));
  assert.ok(!res.headers.has('content-length'));
});
test('if the backend is down the page is served exactly as before', async () => {
  const page = '<html><p id="live-count">Loading the latest tenders&hellip;</p><div id="live-list" data-live="province=Limpopo"></div></html>';
  const env = { ASSETS: { fetch: async () => new Response(page, { headers: { 'content-type': 'text/html' } }) } };
  globalThis.fetch = async () => { throw new Error('down'); };
  const res = await handleSeoListPage(new Request('https://madewelll.co.za/tenders-in-limpopo'), new URL('https://madewelll.co.za/tenders-in-limpopo'), env, {});
  assert.equal(await res.text(), page);
});
