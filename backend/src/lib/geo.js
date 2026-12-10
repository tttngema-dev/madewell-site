// Where a visitor is, roughly (country, region, city). Used only for the admin analytics.
// The IP address itself is never stored: it is used for one lookup and then forgotten. Only the place names are kept.
// 1) A country header from the host (Cloudflare and similar) is used when there is one.
// 2) Otherwise one free lookup (ipwho.is) per address, remembered for a day. If the lookup fails the visit is simply recorded without a place.

const DAY = 864e5, cache = new Map(); // ip -> { at, geo }
const txt = (v, n = 60) => String(v ?? '').replace(/[^\p{L}\p{N} .,'\-()]/gu, '').trim().slice(0, n);

export function isPrivateIp(ip) {
  const s = String(ip || '').replace(/^::ffff:/, '');
  if (!s || s === '::1' || s === 'localhost') return true;
  if (/^(10\.|127\.|192\.168\.|169\.254\.|0\.)/.test(s) || /^172\.(1[6-9]|2\d|3[01])\./.test(s)) return true;
  if (/^(fc|fd|fe80)/i.test(s)) return true;
  return !/^[0-9a-f:.]+$/i.test(s);
}

/** The visitor's real address. Behind Cloudflare / Render the connection itself comes from a data centre (often in the US),
 *  so we read the headers those services add and take the first public address in the chain. */
export function clientIp(req) {
  const h = (k) => { const v = req && req.headers ? req.headers[k] : ''; return Array.isArray(v) ? v[0] : String(v || ''); };
  const chain = [h('cf-connecting-ip'), h('true-client-ip'), ...h('x-forwarded-for').split(','), h('x-real-ip'), req && req.ip]
    .map((x) => String(x || '').trim().replace(/^::ffff:/, '')).filter(Boolean);
  return chain.find((x) => !isPrivateIp(x)) || chain[0] || '';
}

/** What the host already told us, if anything: { country_code, country, region, city } or null. */
export function geoFromHeaders(h) {
  const get = (k) => (h && (typeof h.get === 'function' ? h.get(k) : h[k])) || '';
  const cc = String(get('cf-ipcountry') || get('x-vercel-ip-country') || get('x-country-code') || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc) || cc === 'XX' || cc === 'T1') return null;
  let city = get('x-vercel-ip-city') || get('cf-ipcity') || '', region = get('x-vercel-ip-country-region') || get('cf-region') || '';
  try { city = decodeURIComponent(city); } catch (_) {}
  return { country_code: cc, country: countryName(cc), region: txt(region), city: txt(city) };
}

export function countryName(cc) {
  try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(cc) || cc; } catch (_) { return cc; }
}

/** Clean up whatever the lookup service returned. */
export function normalizeGeo(j) {
  if (!j || j.success === false) return null;
  const cc = String(j.country_code || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return null;
  return { country_code: cc, country: txt(j.country) || countryName(cc), region: txt(j.region), city: txt(j.city) };
}

async function ask(fetchImpl, url, parse) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 2500);
  try { const r = await fetchImpl(url, { signal: ctl.signal, headers: { accept: 'application/json' } }); return r.ok ? parse(await r.json()) : null; }
  catch (_) { return null; } finally { clearTimeout(t); }
}
const SERVICES = [
  (ip) => ['https://ipwho.is/' + encodeURIComponent(ip) + '?fields=success,country,country_code,region,city', normalizeGeo],
  (ip) => ['https://ipapi.co/' + encodeURIComponent(ip) + '/json/', (j) => (j && !j.error ? normalizeGeo({ success: true, country: j.country_name, country_code: j.country_code, region: j.region, city: j.city }) : null)],
];

export async function lookupGeo(ip, headers, fetchImpl = globalThis.fetch) {
  const fromHost = geoFromHeaders(headers);
  if (fromHost && fromHost.city) return fromHost;
  if (isPrivateIp(ip)) return fromHost;
  const hit = cache.get(ip);
  if (hit && Date.now() - hit.at < DAY) return hit.geo || fromHost;
  let geo = null;
  for (const make of SERVICES) { // the second service is only asked when the first one gave no city
    const [url, parse] = make(ip);
    const g = await ask(fetchImpl, url, parse);
    if (g && (!geo || (g.city && !geo.city))) geo = g;
    if (geo && geo.city) break;
  }
  cache.set(ip, { at: Date.now() - (geo ? 0 : DAY - 10 * 60e3), geo }); // a failed lookup is retried after 10 minutes
  if (cache.size > 3000) cache.delete(cache.keys().next().value);
  return geo || fromHost;
}

/** "South Africa · Gauteng · Johannesburg" from the three stored parts. */
export function placeLabel(country, region, city) {
  return [country, region, city].map((x) => String(x || '').trim()).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(' · ') || 'Unknown';
}

/** City first: "Johannesburg, Gauteng". The country is only added for visitors outside South Africa. */
export function cityLabel(country, region, city) {
  const c = String(city || '').trim(), r = String(region || '').trim(), k = String(country || '').trim();
  const abroad = k && !/^south africa$/i.test(k) ? ' · ' + k : '';
  if (c) return c + (r && r !== c ? ', ' + r : '') + abroad;
  if (r) return r + abroad;
  return k || 'Unknown';
}
