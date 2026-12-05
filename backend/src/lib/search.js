/**
 * Tender search: pure functions, no imports (so they are unit-tested with `node --test`).
 *  - multi-word AND matching across title, description, buyer, province and tender number
 *  - a small synonym list ("cleaning" also finds "janitorial") that only WIDENS the match on real tender text
 *  - typo tolerance that only ever suggests words that really occur in the tenders we hold
 *  - filters: status, category, province, buyer, tender type, briefing, closing / published dates, documents, value, CIDB text mention
 * Nothing here invents data: a filter that the tender feed cannot answer simply does not match.
 */
const DAY = 864e5;

const STOP = new Set(['the', 'and', 'for', 'of', 'in', 'at', 'to', 'a', 'an', 'on', 'with', 'tenders', 'tender', 'bid', 'bids', 'rfq', 'rfp']);
export const SYNONYMS = {
  cleaning: ['janitorial', 'hygiene', 'sanitation', 'cleaning'],
  janitorial: ['cleaning', 'janitorial'],
  ict: ['software', 'computer', 'network', 'hardware', 'information technology', 'ict'],
  it: ['software', 'computer', 'network', 'hardware', 'information technology'],
  software: ['ict', 'software', 'application', 'system'],
  security: ['guarding', 'guard', 'surveillance', 'cctv', 'security'],
  guarding: ['security', 'guard', 'guarding'],
  construction: ['building', 'civil', 'roadworks', 'construction'],
  building: ['construction', 'civil', 'building', 'renovation'],
  catering: ['food', 'meals', 'catering'],
  transport: ['vehicle', 'bus', 'logistics', 'haulage', 'transport'],
  vehicle: ['transport', 'vehicle', 'fleet'],
  medical: ['health', 'hospital', 'pharmaceutical', 'clinic', 'medical'],
  maintenance: ['repair', 'repairs', 'refurbishment', 'servicing', 'maintenance'],
  repair: ['maintenance', 'repairs', 'repair'],
  stationery: ['office supplies', 'stationery'],
  printing: ['print', 'printing', 'publication'],
  electrical: ['electrification', 'electrician', 'electrical'],
  plumbing: ['water', 'pipes', 'plumbing'],
  training: ['skills', 'workshop', 'training', 'learnership'],
};

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

export function tokenize(q) {
  return norm(q).split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w) && (w.length >= 2)).slice(0, 8);
}

/** one token -> the list of strings any of which counts as a hit */
export function expandToken(tok) { return [...new Set([tok, ...(SYNONYMS[tok] || [])])]; }

const hit = (hay, term) => (term.length <= 3 ? new RegExp('\\b' + esc(term) + '\\b').test(hay) : hay.includes(term));

function haystackOf(t) {
  if (t._h) return t._h;
  const h = { title: norm(t.title), buyer: norm(t.buyer), rest: norm([t.description, t.province, t.id, t.ocid, t.category].filter(Boolean).join(' ')) };
  Object.defineProperty(t, '_h', { value: h, enumerable: false });
  return h;
}

/** score > 0 when every token (or one of its synonyms) is found; 0 = no match */
export function textScore(t, tokens, { synonyms = true } = {}) {
  if (!tokens.length) return 1;
  const h = haystackOf(t);
  const all = h.title + ' \n ' + h.buyer + ' \n ' + h.rest;
  let score = 1;
  for (const tok of tokens) {
    const terms = synonyms ? expandToken(tok) : [tok];
    const ok = terms.find((x) => hit(all, x));
    if (!ok) return 0;
    if (hit(h.title, tok)) score += 6; else if (terms.some((x) => hit(h.title, x))) score += 3;
    if (hit(h.buyer, tok)) score += 3;
    if (String(t.id || '').toLowerCase() === tok) score += 20;
  }
  return score;
}

export function levenshtein(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** words that really occur in the tenders (titles + buyers), with how often. Built once per list. */
export function buildVocab(list) {
  const m = new Map();
  for (const t of list) for (const w of tokenize(t.title + ' ' + (t.buyer || ''))) if (w.length >= 4) m.set(w, (m.get(w) || 0) + 1);
  return m;
}

/** "cleanning" -> "cleaning" (only when that word exists in the data). Returns the corrected token list or null. */
export function correctTokens(tokens, vocab) {
  let changed = false;
  const out = tokens.map((tok) => {
    if (tok.length < 4 || vocab.has(tok) || SYNONYMS[tok]) return tok;
    const max = tok.length >= 8 ? 2 : 1;
    let best = null, bestD = max + 1, bestN = 0;
    for (const [w, n] of vocab) {
      const d = levenshtein(tok, w, max);
      if (d < bestD || (d === bestD && n > bestN)) { best = w; bestD = d; bestN = n; }
    }
    if (best && bestD <= max) { changed = true; return best; }
    return tok;
  });
  return changed ? out : null;
}

/** type-ahead: buyer names and title words starting with what was typed (real data only) */
export function suggest(list, q, limit = 6) {
  const p = norm(q).trim();
  if (p.length < 2) return { buyers: [], terms: [] };
  const buyers = new Map(), terms = new Map();
  for (const t of list) {
    const b = t.buyer || '';
    if (b && norm(b).includes(p)) buyers.set(b, (buyers.get(b) || 0) + 1);
  }
  for (const [w, n] of buildVocab(list)) if (w.startsWith(p)) terms.set(w, n);
  const top = (m) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([k]) => k);
  return { buyers: top(buyers), terms: top(terms) };
}

const CIDB_WORK = '(?:ce|gb|me|ep|sq|se|sh|sf|sp|sr)';
function cidbMention(t, grade) {
  const g = String(grade).replace(/\D/g, '');
  if (!g) return false;
  const text = norm(t.title + ' ' + (t.description || ''));
  return new RegExp('\\b' + g + '\\s?' + CIDB_WORK + '\\b|\\bcidb\\b[^.\\n]{0,40}\\bgrade\\s*' + g + '\\b|\\bgrade\\s*' + g + '\\b[^.\\n]{0,20}\\bcidb\\b').test(text);
}

const ymdMs = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? Date.parse(s + 'T00:00:00+02:00') : NaN);
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };

/**
 * list: serialized tenders (with .status). params: see the route.
 * Returns { items, expanded, corrected } where corrected = { from, to } when typo tolerance kicked in.
 */
export function search(list, p = {}, now = Date.now()) {
  const { qany, statusFilter, category, province, sort } = p;
  let tokens = tokenize(p.q || '');
  let out = list;
  if (qany) {
    const alts = String(qany).split('|').map((w) => w.trim()).filter(Boolean).slice(0, 12).map(esc);
    if (alts.length) { const re = new RegExp('\\b(' + alts.join('|') + ')\\b', 'i'); out = out.filter((t) => re.test(t.title || '')); }
  }
  if (statusFilter === 'open') out = out.filter((t) => t.status === 'open');
  else if (statusFilter === 'closed') out = out.filter((t) => t.status === 'closed');
  if (category) out = out.filter((t) => (t.category || '').toLowerCase().includes(category));
  if (province) out = out.filter((t) => (t.province || '').toLowerCase() === province);
  if (p.buyer) { const b = norm(p.buyer); out = out.filter((t) => norm(t.buyer).includes(b)); }
  if (p.method) { const m = norm(p.method); out = out.filter((t) => norm(t.method).includes(m)); }
  if (p.briefing === 'required') out = out.filter((t) => t.briefing && t.briefing.required === true);
  else if (p.briefing === 'compulsory') out = out.filter((t) => t.briefing && t.briefing.required === true && t.briefing.compulsory === true);
  if (p.hasDocs) out = out.filter((t) => (t.documentCount || 0) > 0);
  const cf = ymdMs(p.closeFrom), ct = ymdMs(p.closeTo), pf = ymdMs(p.pubFrom), pt = ymdMs(p.pubTo);
  if (!Number.isNaN(cf)) out = out.filter((t) => t.closingDate && new Date(t.closingDate).getTime() >= cf);
  if (!Number.isNaN(ct)) out = out.filter((t) => t.closingDate && new Date(t.closingDate).getTime() < ct + DAY);
  if (!Number.isNaN(pf)) out = out.filter((t) => t.published && new Date(t.published).getTime() >= pf);
  if (!Number.isNaN(pt)) out = out.filter((t) => t.published && new Date(t.published).getTime() < pt + DAY);
  const minV = num(p.minValue), maxV = num(p.maxValue);
  if (minV != null) out = out.filter((t) => typeof t.valueZar === 'number' && t.valueZar >= minV);
  if (maxV != null) out = out.filter((t) => typeof t.valueZar === 'number' && t.valueZar <= maxV);
  if (p.cidb) out = out.filter((t) => cidbMention(t, p.cidb));

  let corrected = null, expanded = [];
  let scored = null;
  if (tokens.length) {
    const run = (toks) => out.map((t) => [t, textScore(t, toks, { synonyms: !p.exact })]).filter(([, s]) => s > 0);
    scored = run(tokens);
    if (!scored.length && !p.exact) {
      const fixed = correctTokens(tokens, buildVocab(list));
      if (fixed) { const again = run(fixed); if (again.length) { scored = again; corrected = { from: tokens.join(' '), to: fixed.join(' ') }; tokens = fixed; } }
    }
    expanded = p.exact ? [] : [...new Set(tokens.flatMap((t) => expandToken(t).filter((x) => x !== t)))].slice(0, 6);
    out = scored.map(([t]) => t);
  }
  const score = new Map((scored || []).map(([t, s]) => [t, s]));
  const rank = (s) => (s.status === 'closed' ? 1 : 0);
  const pubKey = (s) => s.published || s.openingDate || '';
  if (sort === 'newest') out = [...out].sort((a, b) => pubKey(b).localeCompare(pubKey(a)));
  else if (sort === 'closing') {
    out = [...out].sort((a, b) => {
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      const ac = a.closingDate || '', bc = b.closingDate || '';
      if (a.status === 'closed') return bc.localeCompare(ac);
      if (!ac) return 1; if (!bc) return -1;
      return ac.localeCompare(bc);
    });
  } else {
    out = [...out].sort((a, b) => rank(a) - rank(b) || (tokens.length ? (score.get(b) || 0) - (score.get(a) || 0) : 0) || pubKey(b).localeCompare(pubKey(a)));
  }
  return { items: out, expanded, corrected };
}
