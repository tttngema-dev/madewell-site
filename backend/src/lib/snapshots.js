/**
 * Tender snapshots: a copy of a tender kept in Supabase so a link to it keeps working even when the backend
 * has just restarted (Render) and its in-memory tender list is still empty.
 * Used for: links in alert emails, shared links, saved tenders. All best-effort: a failure never breaks the caller.
 * Needs backend/sql/v21_core.sql (table tender_snapshots).
 */
import { supabase } from '../supabase.js';

const recent = new Map(); // ocid -> last write time, so opening the same tender 100 times is one write
const THROTTLE_MS = 6 * 3600e3;
const MAX_KEEP_DAYS = 400;

const lean = (t) => ({
  ocid: t.ocid, id: t.id, title: t.title, description: String(t.description || '').slice(0, 6000), buyer: t.buyer, province: t.province, region: t.region,
  category: t.category, method: t.method, baseStatus: t.baseStatus, published: t.published, openingDate: t.openingDate, closingDate: t.closingDate,
  valueZar: t.valueZar, currency: t.currency, briefing: t.briefing, contact: t.contact, documents: (t.documents || []).slice(0, 100), documentCount: t.documentCount, releaseId: t.releaseId,
});

export async function saveSnapshots(items) {
  try {
    const now = Date.now();
    const rows = [];
    for (const t of items || []) {
      if (!t || !t.ocid || (recent.get(t.ocid) || 0) > now - THROTTLE_MS) continue;
      recent.set(t.ocid, now);
      rows.push({ ocid: t.ocid, data: lean(t), updated_at: new Date(now).toISOString() });
    }
    if (recent.size > 20000) recent.clear();
    if (!rows.length) return 0;
    const { error } = await supabase.from('tender_snapshots').upsert(rows, { onConflict: 'ocid' });
    if (error) { rows.forEach((r) => recent.delete(r.ocid)); console.warn('[snapshots] not saved (run backend/sql/v21_core.sql):', error.message); return 0; }
    return rows.length;
  } catch (e) { console.warn('[snapshots] failed:', e.message); return 0; }
}

export async function loadSnapshot(ocid) {
  try {
    const { data, error } = await supabase.from('tender_snapshots').select('data, updated_at').eq('ocid', String(ocid)).maybeSingle();
    if (error || !data || !data.data || !data.data.ocid) return null;
    return data.data;
  } catch (_) { return null; }
}

/** housekeeping, called from the cron: forget snapshots nobody has refreshed for a long time */
export async function pruneSnapshots() {
  try {
    const cutoff = new Date(Date.now() - MAX_KEEP_DAYS * 864e5).toISOString();
    const { error } = await supabase.from('tender_snapshots').delete().lt('updated_at', cutoff);
    return !error;
  } catch (_) { return false; }
}
