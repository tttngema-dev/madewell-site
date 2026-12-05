/** Pure analytics helpers: strict allowlist + sanitiser, and the summary maths. No imports. */
export const EVENT_NAMES = ['search_performed', 'tender_opened', 'tender_previewed', 'tender_saved', 'signup_completed', 'first_document_completed', 'alert_enabled', 'alert_email_click', 'paywall_shown', 'subscribe_started', 'subscription_active', 'payment_recovered', 'notification_opened', 'pdf_saved', 'tutorial_completed'];
// Only these property keys are kept. Never the search text, names or emails: lengths and counts instead.
export const PROP_KEYS = ['terms_len', 'results', 'filters', 'page', 'source', 'reason', 'tab', 'kind', 'mode', 'plan', 'ms', 'step', 'doc_idx', 'sort', 'province'];

export function cleanProps(p) {
  const out = {};
  if (!p || typeof p !== 'object' || Array.isArray(p)) return out;
  for (const k of PROP_KEYS) {
    const v = p[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.max(-1e9, Math.min(1e9, Math.round(v)));
    else if (typeof v === 'string') { const s = v.replace(/[^\w\-.: ]/g, '').trim().slice(0, 40); if (s) out[k] = s; }
    else if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}
/** -> [{name, props}] (max 20, unknown names dropped) */
export function cleanEvents(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 20).filter((e) => e && EVENT_NAMES.includes(e.name)).map((e) => ({ name: e.name, props: cleanProps(e.props) }));
}
export const validAnon = (v) => /^[a-z0-9]{8,40}$/.test(String(v || ''));

const ratio = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 1000 : null);
/**
 * rows: [{name, anon_id, user_id, created_at}] -> funnel counts and ratios, from the rows given only.
 * who = user_id when known, otherwise anon_id. failedPayments: number of FAILED payment rows in the same window.
 */
export function summarize(rows, { now = Date.now(), days = 30, failedPayments = 0 } = {}) {
  const who = (r) => r.user_id || r.anon_id;
  const byName = {}; const people = {};
  const dayKeys = new Map();
  for (const r of rows || []) {
    byName[r.name] = (byName[r.name] || 0) + 1;
    const w = who(r); if (!w) continue;
    (people[r.name] = people[r.name] || new Set()).add(w);
    const d = String(r.created_at).slice(0, 10);
    (dayKeys.get(w) || dayKeys.set(w, new Set()).get(w)).add(d);
  }
  const n = (name) => (people[name] ? people[name].size : 0);
  const steps = ['search_performed', 'tender_opened', 'tender_previewed', 'tender_saved'];
  const funnel = steps.map((s, i) => ({ step: s, people: n(s), of_previous: i ? ratio(n(s), n(steps[i - 1])) : null, of_first: ratio(n(s), n(steps[0])) }));
  const weekAgo = now - 7 * 864e5;
  const wau = new Set((rows || []).filter((r) => new Date(r.created_at).getTime() >= weekAgo).map(who).filter(Boolean));
  const returning = [...dayKeys.values()].filter((s) => s.size >= 2).length;
  return {
    days, events: (rows || []).length, counts: byName, funnel,
    signup_to_first_document: { signups: n('signup_completed'), first_document: n('first_document_completed'), rate: ratio(n('first_document_completed'), n('signup_completed')) },
    free_to_pro: { started: n('subscribe_started'), active: n('subscription_active'), rate: ratio(n('subscription_active'), n('subscribe_started')) },
    active_people: { weekly: wau.size, returning, total: dayKeys.size },
    alerts: { enabled: n('alert_enabled'), email_clicks: byName.alert_email_click || 0 },
    payment_recovery: { failed_payments: failedPayments, recovered: byName.payment_recovered || 0, rate: ratio(byName.payment_recovered || 0, failedPayments) },
    note: 'Counts come from stored events only. Search text is never stored, only its length.',
  };
}
