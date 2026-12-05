/** Pure rules: which in-app notifications should exist for saved tenders. No imports. */
const DAY = 864e5;
const STATUS_OPEN = ['watching', 'applying'];

/** Which notification_prefs column controls a kind of notification. */
export function prefKeyFor(kind) {
  const k = String(kind || '');
  if (k.startsWith('closing') || k.startsWith('briefing') || k.startsWith('compliance')) return 'closing_soon';
  if (k.startsWith('match')) return 'new_matches';
  if (k.startsWith('payment') || k.startsWith('subscription')) return 'payments';
  if (k.startsWith('document')) return 'documents';
  return null; // unknown kinds are always allowed
}
export const PREF_KEYS = ['closing_soon', 'new_matches', 'payments', 'documents'];

/** Saved tenders -> notification rows for tenders closing within 7 days (or 1 day). Only the tightest bucket is returned. */
export function closingRows(saved, now = Date.now()) {
  const rows = [];
  for (const s of saved || []) {
    if (!s || !s.ocid || !s.closing_date || !STATUS_OPEN.includes(s.status || 'watching')) continue;
    const end = new Date(s.closing_date).getTime();
    if (!Number.isFinite(end) || end <= now) continue;
    const days = (end - now) / DAY;
    const bucket = days <= 1 ? '1d' : days <= 7 ? '7d' : null;
    if (bucket) rows.push({ kind: 'closing', title: bucket === '1d' ? 'Closes within a day' : 'Closes within a week', body: s.title || s.ocid, link: 'tenders.html?ocid=' + encodeURIComponent(s.ocid), dedupeKey: `closing:${s.ocid}:${bucket}` });
    // compulsory briefing coming up (only when the saved row carries a briefing date)
    const b = s.briefing_date ? new Date(s.briefing_date).getTime() : NaN;
    if (Number.isFinite(b) && b > now && (b - now) / DAY <= 2) rows.push({ kind: 'briefing', title: 'Briefing session coming up', body: s.title || s.ocid, link: 'tenders.html?ocid=' + encodeURIComponent(s.ocid), dedupeKey: `briefing:${s.ocid}:2d` });
  }
  return rows;
}
