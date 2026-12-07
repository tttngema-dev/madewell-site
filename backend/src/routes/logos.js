// GET /api/buyer-logo?name=<buyer name>  ->  the buyer's icon from its own website (cached), or 404 (the page then shows initials).
import { Router } from 'express';
import { siteFor, iconCandidates, IMAGE_TYPES, BUYER_SITES } from '../lib/buyerLogos.js';
import { supabase } from '../supabase.js';

export const logosRouter = Router();
const DAY = 864e5, cache = new Map(); // host -> { at, ok, type, buf }
const MAX_BYTES = 300 * 1024;

async function get(url, ms = 6000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: { 'user-agent': 'MadeWellTenders-logo/1.0 (+https://madewelll.co.za)' } }); }
  finally { clearTimeout(t); }
}
// Saved copies live in Supabase (table buyer_logos), so they survive restarts. Memory is only a speed-up in front of it.
async function fromDb(host) {
  try {
    const { data } = await supabase.from('buyer_logos').select('ok, type, data_b64, fetched_at').eq('host', host).maybeSingle();
    if (!data) return null;
    const age = Date.now() - new Date(data.fetched_at).getTime();
    if (data.ok ? age > 180 * DAY : age > 3 * DAY) return null; // old: look again
    return data.ok ? { at: Date.now(), ok: true, type: data.type, buf: Buffer.from(data.data_b64, 'base64') } : { at: Date.now(), ok: false };
  } catch (_) { return null; }
}
async function toDb(host, f) {
  try { await supabase.from('buyer_logos').upsert({ host, ok: f.ok, type: f.type || null, data_b64: f.ok ? f.buf.toString('base64') : null, fetched_at: new Date().toISOString() }); } catch (_) { /* table missing: memory still works */ }
}
async function fetchIcon(host) {
  let found = { at: Date.now(), ok: false };
  try {
    const base = 'https://' + host + '/';
    let html = ''; try { const r = await get(base); if (r.ok) html = (await r.text()).slice(0, 200000); } catch (_) {}
    for (const url of iconCandidates(html, base).slice(0, 6)) {
      try {
        const h = new URL(url).hostname;
        if (h !== host && h !== 'www.' + host && !h.endsWith('.' + host)) continue; // stay on the department's own site
        const r = await get(url); if (!r.ok) continue;
        const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(); if (!IMAGE_TYPES.has(type)) continue;
        const buf = Buffer.from(await r.arrayBuffer()); if (!buf.length || buf.length > MAX_BYTES) continue;
        found = { at: Date.now(), ok: true, type, buf }; break;
      } catch (_) { /* try the next one */ }
    }
  } catch (_) {}
  return found;
}
async function load(host, force = false) {
  const hit = cache.get(host);
  if (!force && hit && Date.now() - hit.at < (hit.ok ? 30 * DAY : DAY)) return hit;
  let found = force ? null : await fromDb(host);
  if (!found) { found = await fetchIcon(host); await toDb(host, found); }
  cache.set(host, found); if (cache.size > 300) cache.delete(cache.keys().next().value);
  return found;
}

// Admin: fetch and save every known department's logo in one go, and see which ones were not found.
logosRouter.post('/admin/logos/warm', async (req, res) => {
  const hosts = [...new Set(BUYER_SITES.map((x) => x[1]))], report = [];
  for (let i = 0; i < hosts.length; i += 4) {
    await Promise.all(hosts.slice(i, i + 4).map(async (h) => { const r = await load(h, true); report.push({ host: h, found: r.ok, bytes: r.ok ? r.buf.length : 0 }); }));
  }
  res.json({ total: hosts.length, found: report.filter((r) => r.found).length, missing: report.filter((r) => !r.found).map((r) => r.host), report });
});

logosRouter.get('/buyer-logo', async (req, res) => {
  const host = siteFor(String(req.query.name || '').slice(0, 200));
  res.set('Access-Control-Allow-Origin', '*');
  if (!host) { res.set('Cache-Control', 'public, max-age=86400'); return res.status(404).end(); }
  const r = await load(host);
  if (!r.ok) { res.set('Cache-Control', 'public, max-age=43200'); return res.status(404).end(); }
  res.set({ 'Content-Type': r.type, 'Cache-Control': 'public, max-age=604800', 'Cross-Origin-Resource-Policy': 'cross-origin', 'X-Content-Type-Options': 'nosniff' });
  res.end(r.buf);
});
