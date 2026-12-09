// GET /api/buyer-logo?name=<buyer name>  ->  the buyer's icon from its own website (cached), or 404 (the page then shows initials).
import { Router } from 'express';
import https from 'node:https';
import { siteFor, iconCandidates, IMAGE_TYPES, BUYER_SITES, wikiUrl, wikiThumb, wikiNameUrl, nameKey, distinctive, guessHosts, looksLikeMailLogin, isMailIconUrl, OWN_SITE_UNRELIABLE, LOGO_FIX_DATE } from '../lib/buyerLogos.js';
import { supabase } from '../supabase.js';
import { getTendersForAlerts } from './tenders.js';

export const logosRouter = Router();
const DAY = 864e5, cache = new Map(); // host -> { at, ok, type, buf }
const MAX_BYTES = 300 * 1024;

const WIKI_CHECK = {}; // (reserved: per-site title checks)
const extraOk = new Set(); // guessed municipal/agency sites being checked right now
const OWN_HOSTS = [...new Set(BUYER_SITES.map((x) => x[1]))];
/** Many government sites have a broken certificate chain that Node refuses. For these public icons only (fixed list of sites,
 *  image type and size checked, nothing sent but the request) we retry without the certificate check. */
function rawGet(url, ms, hops = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (!OWN_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith('.' + h)) && !(extraOk.has(u.hostname.replace(/^www\./, '')) && /^[a-z0-9.-]+\.(gov|org|co)\.za$/.test(u.hostname))) return reject(new Error('not an allowed host'));
    const req = https.request(u, { method: 'GET', rejectUnauthorized: false, timeout: ms, headers: { 'user-agent': UA, accept: 'text/html,image/*,*/*;q=0.8' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 3) { res.resume(); return rawGet(new URL(res.headers.location, u).toString(), ms, hops + 1).then(resolve, reject); }
      const chunks = []; let n = 0;
      res.on('data', (c) => { n += c.length; if (n > 1.5e6) { req.destroy(new Error('too big')); } else chunks.push(c); });
      res.on('end', () => { const buf = Buffer.concat(chunks); resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, headers: { get: (k) => res.headers[String(k).toLowerCase()] || null }, text: async () => buf.toString('utf8'), arrayBuffer: async () => buf, json: async () => JSON.parse(buf.toString('utf8')) }); });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { name: 'AbortError' })));
    req.on('error', reject); req.end();
  });
}
const UA = 'MadeWellTenders/1.0 (https://madewelll.co.za; logo lookup) Mozilla/5.0 Chrome/124';
async function get(url, ms = 6000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: { 'user-agent': UA, accept: 'text/html,image/*,*/*;q=0.8' } }); }
  catch (e) {
    try { return await rawGet(url, ms); } catch (_) { throw e; }
  } finally { clearTimeout(t); }
}

// Saved copies live in Supabase (table buyer_logos), so they survive restarts. Memory is only a speed-up in front of it.
async function fromDb(host) {
  try {
    const { data } = await supabase.from('buyer_logos').select('ok, type, data_b64, fetched_at').eq('host', host).maybeSingle();
    if (!data) return null;
    if (OWN_SITE_UNRELIABLE.has(host) && new Date(data.fetched_at) < new Date(LOGO_FIX_DATE)) return null; // may hold a wrong icon: look again
    const age = Date.now() - new Date(data.fetched_at).getTime();
    if (data.ok ? age > 180 * DAY : age > 3 * DAY) return null; // old: look again
    return data.ok ? { at: Date.now(), ok: true, type: data.type, buf: Buffer.from(data.data_b64, 'base64') } : { at: Date.now(), ok: false };
  } catch (_) { return null; }
}
async function toDb(host, f) {
  try { await supabase.from('buyer_logos').upsert({ host, ok: f.ok, type: f.type || null, data_b64: f.ok ? f.buf.toString('base64') : null, fetched_at: new Date().toISOString() }); } catch (_) { /* table missing: memory still works */ }
}
let wikiGate = Promise.resolve();
/** Wikipedia asks for polite use: one request at a time, a short pause between them, and patience when it says slow down. */
function wikiGet(url, ms = 10000) {
  const run = async () => {
    for (let i = 0; i < 3; i++) {
      const r = await get(url, ms);
      if (r.status === 429 || r.status >= 500) { await new Promise((ok) => setTimeout(ok, 1500 * (i + 1))); continue; }
      return r;
    }
    return get(url, ms);
  };
  const p = wikiGate.then(run, run); wikiGate = p.then(() => new Promise((ok) => setTimeout(ok, 250)), () => new Promise((ok) => setTimeout(ok, 250)));
  return p;
}
async function grab(u, why, ms) {
  try {
    const r = await get(u, ms); if (!r.ok) { why.push(r.status + ' ' + new URL(u).hostname); return null; }
    const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(); if (!IMAGE_TYPES.has(type)) { why.push('not an image: ' + type); return null; }
    const buf = Buffer.from(await r.arrayBuffer()); if (!buf.length || buf.length > MAX_BYTES) { why.push('empty or too big'); return null; }
    return { type, buf };
  } catch (e) { why.push('error ' + (e.name || '')); return null; }
}
async function fetchIcon(host) {
  const why = [], done = (g, src) => ({ at: Date.now(), ok: true, type: g.type, buf: g.buf, src });
  // 1. the department's own site (slow from abroad, so be patient, and try the www address too)
  for (const h of OWN_SITE_UNRELIABLE.has(host) ? [] : [host, 'www.' + host]) {
    let html = ''; let base = 'https://' + h + '/';
    try { const r = await get(base, 15000); if (r.ok) html = (await r.text()).slice(0, 200000); else why.push('home page ' + r.status); } catch (e) { why.push('home page unreachable'); continue; }
    if (looksLikeMailLogin(html)) { why.push('home page is a webmail sign-in'); break; } // its icon would be Microsoft's, not theirs
    for (const u of iconCandidates(html, base).slice(0, 5)) {
      if (isMailIconUrl(u)) continue;
      const uh = new URL(u).hostname; if (uh !== h && !uh.endsWith('.' + host)) continue;
      const g = await grab(u, why, 15000); if (g) return done(g, 'own site');
    }
    break;
  }
  // 2. Wikipedia: the picture at the top of the organisation's article is normally its logo
  try {
    const wu = wikiUrl(host);
    if (wu) { const r = await wikiGet(wu); const t = r.ok ? wikiThumb(await r.json(), WIKI_CHECK[host] || '') : ''; if (t) { const g = await grab(t, why, 10000); if (g) return done(g, 'wikipedia'); } else why.push(r.ok ? 'no wikipedia picture' : 'wikipedia ' + r.status); }
  } catch (e) { why.push('wikipedia error'); }
  // 3. icon services
  if (OWN_SITE_UNRELIABLE.has(host)) return { at: Date.now(), ok: false, why: why.slice(0, 5).join('; ') || 'no trustworthy logo found' }; // better initials than the wrong logo
  for (const u of ['https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=' + encodeURIComponent('https://www.' + host) + '&size=128', 'https://icons.duckduckgo.com/ip3/' + host + '.ico']) {
    const g = await grab(u, why, 8000); if (g) return done(g, 'icon service');
  }
  return { at: Date.now(), ok: false, why: why.slice(0, 5).join('; ') };
}
async function fetchByName(name) {
  const why = [];
  // 1. a guessed website of its own (kept only if the page really mentions the buyer's name)
  const words = distinctive(name);
  for (const h of guessHosts(name)) {
    extraOk.add(h);
    try {
      let html = '', base = 'https://' + h + '/';
      try { const r = await get(base, 8000); if (!r.ok) continue; html = (await r.text()).slice(0, 200000); } catch (_) { continue; }
      if (!words.some((w) => html.toLowerCase().includes(w))) { why.push(h + ' is a different site'); continue; }
      if (looksLikeMailLogin(html)) { why.push(h + ' is a webmail sign-in'); continue; }
      for (const u of iconCandidates(html, base).slice(0, 4)) { const uh = new URL(u).hostname; if (uh !== h && !uh.endsWith('.' + h)) continue; const g = await grab(u, why, 8000); if (g) return { at: Date.now(), ok: true, type: g.type, buf: g.buf, src: 'own site (guessed)' }; }
    } finally { extraOk.delete(h); }
  }
  // 2. Wikipedia, by name
  try {
    const r = await wikiGet(wikiNameUrl(name)); const t = r.ok ? wikiThumb(await r.json(), name) : '';
    if (t) { const g = await grab(t, why, 10000); if (g) return { at: Date.now(), ok: true, type: g.type, buf: g.buf, src: 'wikipedia (by name)' }; }
    else why.push(r.ok ? 'no matching wikipedia picture' : 'wikipedia ' + r.status);
  } catch (e) { why.push('wikipedia error'); }
  return { at: Date.now(), ok: false, why: why.slice(0, 4).join('; ') };
}
async function load(host, force = false) {
  const hit = cache.get(host);
  if (!force && hit && Date.now() - hit.at < (hit.ok ? 30 * DAY : DAY)) return hit;
  let found = force ? null : await fromDb(host);
  if (!found) { found = host.startsWith('name:') ? await fetchByName(host.slice(5)) : await fetchIcon(host); await toDb(host, found); }
  cache.set(host, found); if (cache.size > 300) cache.delete(cache.keys().next().value);
  return found;
}

// Admin: fetch and save every known department's logo. Runs in the background (it can take minutes) and the admin page checks on it.
let job = { running: false, total: 0, done: 0, report: [] };
async function runWarm() {
  const hosts = [...new Set(BUYER_SITES.map((x) => x[1]))];
  job = { running: true, total: hosts.length, done: 0, report: [] };
  for (let i = 0; i < hosts.length; i += 4) {
    await Promise.all(hosts.slice(i, i + 4).map(async (h) => {
      const r = await load(h, true); job.done++;
      job.report.push({ host: h, found: r.ok, source: r.src || '', why: r.why || '' });
    }));
  }
  // buyers we have no website for (municipalities, universities, smaller bodies): look each up by its own name
  try {
    const counts = new Map();
    for (const t of await getTendersForAlerts()) { const b = String(t.buyer || '').trim(); if (b && !siteFor(b)) counts.set(b, (counts.get(b) || 0) + 1); }
    const names = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 150).map((x) => x[0]);
    job.total += names.length;
    for (let i = 0; i < names.length; i += 4) {
      await Promise.all(names.slice(i, i + 4).map(async (n) => { const r = await load(nameKey(n), true); job.done++; job.report.push({ host: n, found: r.ok, source: r.src || '', why: r.why || '' }); }));
    }
  } catch (e) { console.error('logo names', e.message); }
  job.running = false;
}
function jobView() {
  const found = job.report.filter((r) => r.found);
  return { running: job.running, total: job.total, done: job.done, found: found.length, bySource: found.reduce((m, r) => ((m[r.source] = (m[r.source] || 0) + 1), m), {}),
    missing: job.report.filter((r) => !r.found).map((r) => r.host + (r.why ? ' (' + r.why + ')' : '')) };
}
logosRouter.post('/admin/logos/warm', (req, res) => { if (!job.running) runWarm().catch((e) => { job.running = false; console.error('logo warm', e.message); }); res.status(202).json(jobView()); });
logosRouter.get('/admin/logos/warm', (req, res) => res.json(jobView()));

logosRouter.get('/buyer-logo', async (req, res) => {
  const nm = String(req.query.name || '').slice(0, 200);
  const host = siteFor(nm) || (distinctive(nm).length ? nameKey(nm) : '');
  res.set('Access-Control-Allow-Origin', '*');
  if (!host) { res.set('Cache-Control', 'public, max-age=86400'); return res.status(404).end(); }
  const r = await load(host);
  if (!r.ok) { res.set('Cache-Control', 'public, max-age=43200'); return res.status(404).end(); }
  res.set({ 'Content-Type': r.type, 'Cache-Control': 'public, max-age=604800', 'Cross-Origin-Resource-Policy': 'cross-origin', 'X-Content-Type-Options': 'nosniff' });
  res.end(r.buf);
});
