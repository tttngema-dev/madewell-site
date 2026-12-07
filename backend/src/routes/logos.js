// GET /api/buyer-logo?name=<buyer name>  ->  the buyer's icon from its own website (cached), or 404 (the page then shows initials).
import { Router } from 'express';
import { siteFor, iconCandidates, IMAGE_TYPES } from '../lib/buyerLogos.js';

export const logosRouter = Router();
const DAY = 864e5, cache = new Map(); // host -> { at, ok, type, buf }
const MAX_BYTES = 300 * 1024;

async function get(url, ms = 6000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: { 'user-agent': 'MadeWellTenders-logo/1.0 (+https://madewelll.co.za)' } }); }
  finally { clearTimeout(t); }
}
async function load(host) {
  const hit = cache.get(host);
  if (hit && Date.now() - hit.at < (hit.ok ? 30 * DAY : DAY)) return hit;
  let found = { at: Date.now(), ok: false };
  try {
    const base = 'https://' + host + '/';
    let html = ''; try { const r = await get(base); if (r.ok) html = (await r.text()).slice(0, 200000); } catch (_) {}
    for (const url of iconCandidates(html, base).slice(0, 5)) {
      try {
        if (new URL(url).hostname.replace(/^www\./, '') !== new URL(base).hostname.replace(/^www\./, '') && !new URL(url).hostname.endsWith('.' + host)) continue; // stay on the department's own site
        const r = await get(url); if (!r.ok) continue;
        const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(); if (!IMAGE_TYPES.has(type)) continue;
        const buf = Buffer.from(await r.arrayBuffer()); if (!buf.length || buf.length > MAX_BYTES) continue;
        found = { at: Date.now(), ok: true, type, buf }; break;
      } catch (_) { /* try the next one */ }
    }
  } catch (_) {}
  cache.set(host, found); if (cache.size > 300) cache.delete(cache.keys().next().value);
  return found;
}

logosRouter.get('/buyer-logo', async (req, res) => {
  const host = siteFor(String(req.query.name || '').slice(0, 200));
  res.set('Access-Control-Allow-Origin', '*');
  if (!host) { res.set('Cache-Control', 'public, max-age=86400'); return res.status(404).end(); }
  const r = await load(host);
  if (!r.ok) { res.set('Cache-Control', 'public, max-age=43200'); return res.status(404).end(); }
  res.set({ 'Content-Type': r.type, 'Cache-Control': 'public, max-age=604800', 'Cross-Origin-Resource-Policy': 'cross-origin', 'X-Content-Type-Options': 'nosniff' });
  res.end(r.buf);
});
