/** Pure compliance-tracker helpers. User-entered dates only: nothing here is an official verification. */
const DAY = 864e5;
export const KINDS = ['tax', 'bbbee', 'csd', 'cidb', 'coida', 'other'];
export const KIND_LABELS = { tax: 'Tax compliance', bbbee: 'B-BBEE certificate', csd: 'CSD registration', cidb: 'CIDB grading', coida: 'COIDA letter of good standing', other: 'Other document' };
export const DISCLAIMER = 'Dates are entered by you. Made Well does not check them with SARS, CSD, CIDB or any other authority, so always confirm on the official source.';

const sastDay = (ms) => Math.floor((ms + 2 * 36e5) / DAY); // South Africa = UTC+2, no DST
const dateMs = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? Date.parse(d + 'T00:00:00Z') : NaN);

/** { status: valid | expiring | expired | no_expiry, daysLeft } */
export function complianceStatus(item, now = Date.now()) {
  const e = dateMs(item && item.expires_on);
  if (!Number.isFinite(e)) return { status: 'no_expiry', daysLeft: null };
  const daysLeft = Math.floor(e / DAY) - sastDay(now);
  return { status: daysLeft < 0 ? 'expired' : daysLeft <= 30 ? 'expiring' : 'valid', daysLeft };
}

/** Validate user input. Returns { ok, value } or { ok:false, error }. */
export function cleanItem(b = {}) {
  const kind = String(b.kind || '').toLowerCase();
  if (!KINDS.includes(kind)) return { ok: false, error: 'Pick a document type.' };
  const s = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
  const label = s(b.label, 80) || KIND_LABELS[kind];
  const date = (v, name) => { const x = s(v, 10); if (!x) return { v: null }; const m = dateMs(x); return Number.isFinite(m) && new Date(m).toISOString().slice(0, 10) === x ? { v: x } : { err: name + ' is not a valid date (use YYYY-MM-DD).' }; };
  const iss = date(b.issued_on, 'Issue date'), exp = date(b.expires_on, 'Expiry date');
  if (iss.err || exp.err) return { ok: false, error: iss.err || exp.err };
  if (iss.v && exp.v && exp.v < iss.v) return { ok: false, error: 'The expiry date is before the issue date.' };
  return { ok: true, value: { kind, label, reference: s(b.reference, 60) || null, issued_on: iss.v, expires_on: exp.v, notes: s(b.notes, 500) || null } };
}

/** Reminder rows at 30 / 7 / 0 days (and once when it has expired in the last 30 days). Tightest bucket only. */
export function complianceRows(items, now = Date.now()) {
  const rows = [];
  for (const it of items || []) {
    const { status, daysLeft } = complianceStatus(it, now);
    if (status === 'no_expiry' || status === 'valid') continue;
    const bucket = daysLeft < 0 ? (daysLeft >= -30 ? 'expired' : null) : daysLeft === 0 ? '0d' : daysLeft <= 7 ? '7d' : '30d';
    if (!bucket) continue;
    const name = it.label || KIND_LABELS[it.kind] || 'Document';
    const title = bucket === 'expired' ? name + ' has passed its date' : bucket === '0d' ? name + ' expires today' : name + ' expires in ' + daysLeft + ' day' + (daysLeft === 1 ? '' : 's');
    rows.push({ kind: 'compliance', title, body: 'Based on the date you entered. Check the official source and renew if needed.', link: 'dashboard.html#compliance', dedupeKey: `compliance:${it.id}:${it.expires_on}:${bucket}` });
  }
  return rows;
}
