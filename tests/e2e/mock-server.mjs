// A tiny stand-in for the Made Well backend + Cloudflare, used only by the browser tests.
// It serves ./frontend, mimics /tenders -> tenders.html, and answers /api/* using the REAL search code from backend/src/lib/search.js.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { search, suggest } from '../../backend/src/lib/search.js';
import { listingCard } from '../../worker/index.js';
import { canAttribute, normalizeCode } from '../../backend/src/lib/affiliate.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf' };
const DAY = 864e5;
const now = Date.now();
const provs = ['Gauteng', 'Western Cape', 'KwaZulu-Natal', 'Limpopo', 'Eastern Cape'];
const words = ['Cleaning services', 'Security guarding', 'Construction of roads', 'Supply of stationery', 'Janitorial supplies', 'IT software licences', 'Catering for events', 'Vehicle maintenance'];
export const TENDERS = Array.from({ length: 47 }, (_, i) => {
  const closeIn = i % 9 === 0 ? -3 : (i % 7) + 1 + (i % 3) * 8;
  return {
    ocid: 'ocds-9t57fa-' + String(1000 + i), id: 'REF/' + (2026000 + i), title: words[i % words.length] + ' ' + (i + 1), description: 'Work description number ' + i + (i % 5 === 0 ? ' CIDB grade 5 CE contractor' : ''),
    buyer: ['City of Johannesburg', 'SANRAL', 'Department of Health', 'ICT Department'][i % 4], province: provs[i % provs.length], category: ['services', 'goods', 'works'][i % 3], method: 'Open tender',
    baseStatus: 'active', published: new Date(now - (i % 20) * DAY).toISOString(), openingDate: new Date(now - (i % 20) * DAY).toISOString(), closingDate: new Date(now + closeIn * DAY).toISOString(),
    valueZar: i % 6 === 0 ? 2500000 : null, currency: 'ZAR', briefing: i % 4 === 0 ? { required: true, compulsory: i % 8 === 0 } : { required: null }, contact: i % 2 ? { name: 'Buyer Contact', email: 'buyer@example.org', phone: '' } : null,
    documents: i % 3 === 0 ? [{ id: 'd1', title: 'Bid document.pdf', url: 'http://localhost/doc.pdf', format: 'application/pdf' }] : [], documentCount: i % 3 === 0 ? 1 : 0,
    status: closeIn < 0 ? 'closed' : 'open', isNew: i % 11 === 0,
  };
});

// knobs the tests can turn through POST /__ctl
export const ctl = { aff: { creators: [], me: null, clicks: [], attributions: [], referred: [], applied: [] }, detailFailures: 0, detailCalls: 0, delays: {}, saved: [], patches: [], logs: [], signedIn: false, ssr: false, searchCalls: [], deleted: [], edits: [], notifs: [], comp: [], nprefs: {}, billing: null };
const json = (res, code, body, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', ...headers }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function start(port = 0) {
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    if (req.method === 'OPTIONS') return json(res, 204, {}, { 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' });
    if (p === '/__ctl') { const b = await readBody(req); if (b.reset) Object.assign(ctl, { aff: { creators: [], me: null, clicks: [], attributions: [], referred: [], applied: [] }, ssr: false, detailFailures: 0, detailCalls: 0, delays: {}, saved: [], patches: [], logs: [], searchCalls: [], deleted: [], edits: [], notifs: [], comp: [], nprefs: {}, billing: null }); delete b.reset; Object.assign(ctl, b); return json(res, 200, ctl); } // reset first, then apply the other settings sent with it
    if (p === '/__state') return json(res, 200, ctl);
    if (p.startsWith('/api/')) {
      if (p === '/api/tenders') {
        const q = Object.fromEntries(u.searchParams);
        ctl.searchCalls.push(q);
        const d = ctl.delays[q.q || ''] || 0; if (d) await sleep(d);
        if (q.q === 'boom') return json(res, 502, { ok: false, error: 'Could not load tenders right now. Try again shortly.' });
        const params = { q: q.q, statusFilter: q.status, category: q.category, province: (q.province || '').toLowerCase(), sort: q.sort, buyer: q.buyer, briefing: q.briefing, hasDocs: q.hasDocs === '1', closeFrom: q.closeFrom, closeTo: q.closeTo, pubFrom: q.pubFrom, minValue: q.minValue, maxValue: q.maxValue, cidb: q.cidb, method: q.method, exact: q.exact === '1' };
        const r = search(TENDERS, params, Date.now());
        const size = +q.pageSize || 20, page = +q.page || 1;
        return json(res, 200, { ok: true, total: r.items.length, openCount: r.items.filter((t) => t.status === 'open').length, items: r.items.slice((page - 1) * size, page * size), expanded: r.expanded, corrected: r.corrected });
      }
      if (p === '/api/tenders/suggest') return json(res, 200, { ok: true, ...suggest(TENDERS, u.searchParams.get('q') || '') });
      if (p.startsWith('/api/tenders/')) {
        const ocid = decodeURIComponent(p.slice('/api/tenders/'.length));
        ctl.detailCalls++;
        if (ctl.detailFailures > 0) { ctl.detailFailures--; return json(res, 503, { ok: false, retry: true, error: 'Tender list is still loading' }); }
        const t = TENDERS.find((x) => x.ocid === ocid);
        return t ? json(res, 200, { ok: true, item: t, from: 'live' }) : json(res, 404, { ok: false, error: 'Tender not found' });
      }
      if (p === '/api/affiliate/lookup') { const c = normalizeCode(u.searchParams.get('code')); return json(res, 200, { ok: true, valid: !!ctl.aff.creators.find((x) => x.code === c && x.status === 'approved') }); }
      if (p === '/api/affiliate/click' && req.method === 'POST') { const b = await readBody(req); ctl.aff.clicks.push(b.code); res.writeHead(204, { 'Access-Control-Allow-Origin': '*' }); return res.end(); }
      if (p === '/api/affiliate/attribute' && req.method === 'POST') { const b = await readBody(req); const a = ctl.aff.creators.find((x) => x.code === normalizeCode(b.code)); const v = canAttribute({ affiliate: a, user: { id: 'u1', email: 'me@example.org' }, alreadyReferred: ctl.aff.referred.includes('u1'), hasPaid: false }); ctl.aff.attributions.push({ code: b.code, source: b.source, ok: v.ok }); if (v.ok) ctl.aff.referred.push('u1'); return json(res, 200, { ok: true, attributed: v.ok, reason: v.reason }); }
      if (p === '/api/affiliate/me' && req.method === 'GET') return json(res, 200, { ok: true, affiliate: ctl.aff.me, stats: ctl.aff.stats, terms: {} });
      if (p === '/api/affiliate/me' && req.method === 'PATCH') { const b = await readBody(req); if (ctl.aff.me) ctl.aff.me.payout = b.payout; return json(res, 200, { ok: true }); }
      if (p === '/api/affiliate/apply' && req.method === 'POST') { const b = await readBody(req); if (ctl.aff.creators.find((x) => x.code === normalizeCode(b.code))) return json(res, 409, { ok: false, error: 'That code is taken. Please choose another one.' }); ctl.aff.applied.push(b); ctl.aff.me = { code: normalizeCode(b.code), display_name: b.display_name, status: 'pending', payout: b.payout }; return json(res, 200, { ok: true }); }
      if (p === '/api/account/saved' && req.method === 'GET') return json(res, ctl.signedIn ? 200 : 401, ctl.signedIn ? { ok: true, items: ctl.saved } : { ok: false });
      if (p === '/api/account/saved' && req.method === 'POST') { const b = await readBody(req); let row = ctl.saved.find((s) => s.ocid === b.ocid); if (!row) { row = { id: ctl.saved.length + 1, status: 'watching', ...b }; ctl.saved.push(row); } return json(res, 200, { ok: true, item: row }); }
      if (p.startsWith('/api/account/saved/ocid/')) { const o = decodeURIComponent(p.split('/').pop()); const row = ctl.saved.find((s) => s.ocid === o); return json(res, 200, { ok: true, saved: !!row, item: row || null }); }
      if (p.startsWith('/api/account/saved/') && req.method === 'PATCH') { const b = await readBody(req); ctl.patches.push(b); const row = ctl.saved.find((s) => String(s.id) === p.split('/').pop()); if (row) Object.assign(row, b); return json(res, 200, { ok: true, item: row }); }
      // ---- dashboard endpoints (v21 tests)
      if (p === '/api/account/saved' && req.method === 'GET' && ctl.signedIn) return json(res, 200, { ok: true, items: ctl.saved });
      if (p.startsWith('/api/account/saved/') && req.method === 'DELETE') { const id = p.split('/').pop(); ctl.deleted = (ctl.deleted || []).concat(id); ctl.saved = ctl.saved.filter((x) => String(x.id) !== id); return json(res, 200, { ok: true }); }
      if (p === '/api/account/profile') return json(res, 200, { ok: true, profile: { registered_name: 'Test Co' }, email: 'me@example.org' });
      if (p === '/api/account/company-docs') return json(res, 200, { ok: true, items: [] });
      if (p === '/api/account/signature') return json(res, 200, { ok: true, signature: null });
      if (p === '/api/account/doc-edits') return json(res, 200, { ok: true, items: ctl.edits || [] });
      if (p === '/api/account/alerts') return json(res, 200, { ok: true, prefs: { enabled: true, categories: [], provinces: [], keywords: ['cleaning'] }, matches: 12, newMatches: 5, maxPerDay: 10 });
      if (p === '/api/billing/export') return json(res, 200, { ok: true, pro: true });
      if (p === '/api/billing/status') return json(res, 200, ctl.billing || { ok: true, price: 199, pro: false, subscription: null, state: 'none', trial: { used: false, doc: null }, download: { used: false }, export: { used: false } });
      if (p === '/api/account/notifications' && req.method === 'GET') return json(res, 200, { ok: true, items: ctl.notifs || [], unread: (ctl.notifs || []).filter((n) => !n.read_at).length });
      if (p === '/api/account/notifications/read') { const b = await readBody(req); (ctl.notifs || []).forEach((n) => { if (b.all || (b.ids || []).includes(n.id)) n.read_at = new Date().toISOString(); }); return json(res, 200, { ok: true }); }
      if (p === '/api/account/notification-prefs') { if (req.method === 'PUT') Object.assign(ctl.nprefs = ctl.nprefs || {}, await readBody(req)); return json(res, 200, { ok: true, prefs: { closing_soon: true, new_matches: true, payments: true, documents: true, ...(ctl.nprefs || {}) } }); }
      if (p === '/api/account/compliance' && req.method === 'GET') return json(res, 200, { ok: true, items: ctl.comp || [] });
      if (p === '/api/account/compliance' && req.method === 'POST') { const b = await readBody(req); const d = b.expires_on ? Math.floor((Date.parse(b.expires_on) - Date.now()) / DAY) : null; const row = { id: '00000000-0000-4000-8000-00000000000' + ((ctl.comp = ctl.comp || []).length + 1), ...b, status: d == null ? 'no_expiry' : d < 0 ? 'expired' : d <= 30 ? 'expiring' : 'valid', days_left: d }; ctl.comp.push(row); return json(res, 200, { ok: true, item: row }); }
      if (p.startsWith('/api/account/compliance/') && req.method === 'DELETE') { ctl.comp = (ctl.comp || []).filter((x) => x.id !== p.split('/').pop()); return json(res, 200, { ok: true }); }
      if (p === '/api/events') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*' }); return res.end(); }
      return json(res, 404, { ok: false, error: 'not mocked: ' + p });
    }
    let file = p === '/' ? '/index.html' : p === '/tenders' ? '/tenders.html' : p;
    let fp = path.join(root, decodeURIComponent(file));
    if (!fp.startsWith(root)) { res.writeHead(403); return res.end(); }
    if (!fs.existsSync(fp) && fs.existsSync(fp + '.html')) fp += '.html';
    if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    if (p === '/tenders' && !u.search && ctl.ssr) { // mimic the Worker: write the first tenders into the HTML of the plain page
      const first = search(TENDERS, { statusFilter: 'all', sort: 'recommended' }, Date.now()).items.slice(0, 20);
      const html = fs.readFileSync(fp, 'utf8').replace(/(<section id="results"[^>]*)>[\s\S]*?<\/section>/, (m, a) => a + ' data-ssr="1">' + first.map(listingCard).join('') + '</section>');
      res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(html);
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
    fs.createReadStream(fp).pipe(res);
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r({ server, port: server.address().port })));
}
