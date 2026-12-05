/**
 * In-app notification centre + preferences, and the daily cron that creates closing-soon / compliance reminders.
 * Other code calls notify() / notifyMany(): they respect the person's preferences, ignore duplicates and never throw.
 */
import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { supabase } from '../supabase.js';
import { prefKeyFor, PREF_KEYS, closingRows } from '../lib/notificationRules.js';
import { pruneClosedSaved } from '../lib/savedPrune.js';
import { complianceRows } from '../lib/compliance.js';

export const notificationsRouter = Router();
const DEFAULT_PREFS = { closing_soon: true, new_matches: true, payments: true, documents: true };

async function prefsFor(userIds) {
  const map = new Map();
  for (let i = 0; i < userIds.length; i += 200) {
    const { data } = await supabase.from('notification_prefs').select('*').in('user_id', userIds.slice(i, i + 200));
    (data || []).forEach((r) => map.set(r.user_id, r));
  }
  return map;
}

/** rows: [{ userId, kind, title, body, link, dedupeKey }] -> number inserted (best effort) */
export async function notifyMany(rows) {
  try {
    const list = (rows || []).filter((r) => r && r.userId && r.kind && r.title);
    if (!list.length) return 0;
    const prefs = await prefsFor([...new Set(list.map((r) => r.userId))]);
    const keep = list.filter((r) => { const k = prefKeyFor(r.kind); const p = prefs.get(r.userId); return !k || !p || p[k] !== false; });
    if (!keep.length) return 0;
    const mk = (r) => ({ user_id: r.userId, kind: r.kind, title: String(r.title).slice(0, 160), body: r.body ? String(r.body).slice(0, 400) : null, link: r.link ? String(r.link).slice(0, 300) : null, dedupe_key: r.dedupeKey ? String(r.dedupeKey).slice(0, 200) : null });
    const keyed = keep.filter((r) => r.dedupeKey).map(mk), plain = keep.filter((r) => !r.dedupeKey).map(mk);
    let n = 0;
    for (let i = 0; i < keyed.length; i += 200) {
      const { data, error } = await supabase.from('notifications').upsert(keyed.slice(i, i + 200), { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true }).select('id');
      if (error) console.error('[notify]', error.message); else n += (data || []).length;
    }
    if (plain.length) { const { error } = await supabase.from('notifications').insert(plain); if (error) console.error('[notify]', error.message); else n += plain.length; }
    return n;
  } catch (e) { console.error('[notify] failed:', e.message); return 0; }
}
export const notify = (userId, n) => notifyMany([{ userId, ...(n || {}) }]);

// ---------------------------------------------------------------- user endpoints
notificationsRouter.get('/account/notifications', requireAuth, async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 30));
    const { data, error } = await supabase.from('notifications').select('id, kind, title, body, link, created_at, read_at').eq('user_id', req.user.id).order('created_at', { ascending: false }).limit(limit);
    if (error) throw error;
    const { count } = await supabase.from('notifications').select('id', { count: 'exact', head: true }).eq('user_id', req.user.id).is('read_at', null);
    res.json({ ok: true, items: data || [], unread: count || 0 });
  } catch (err) {
    console.error('[notifications get]', err.message);
    res.status(500).json({ ok: false, error: 'Could not load notifications. Run backend/sql/v21_notifications.sql in Supabase.' });
  }
});

notificationsRouter.post('/account/notifications/read', requireAuth, async (req, res) => {
  try {
    const b = req.body || {};
    let q = supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', req.user.id).is('read_at', null);
    if (!b.all) {
      const ids = (Array.isArray(b.ids) ? b.ids : []).map((x) => parseInt(x, 10)).filter((x) => Number.isInteger(x) && x > 0).slice(0, 200);
      if (!ids.length) return res.status(400).json({ ok: false, error: 'Nothing to mark as read.' });
      q = q.in('id', ids);
    }
    const { error } = await q;
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    console.error('[notifications read]', err.message);
    res.status(500).json({ ok: false, error: 'Could not update notifications.' });
  }
});

notificationsRouter.get('/account/notification-prefs', requireAuth, async (req, res) => {
  try {
    const { data, error } = await supabase.from('notification_prefs').select('*').eq('user_id', req.user.id).maybeSingle();
    if (error) throw error;
    const prefs = { ...DEFAULT_PREFS }; PREF_KEYS.forEach((k) => { if (data && typeof data[k] === 'boolean') prefs[k] = data[k]; });
    res.json({ ok: true, prefs });
  } catch (err) {
    console.error('[notification prefs get]', err.message);
    res.status(500).json({ ok: false, error: 'Could not load your notification settings.' });
  }
});

notificationsRouter.put('/account/notification-prefs', requireAuth, async (req, res) => {
  try {
    const b = req.body || {}; const row = { user_id: req.user.id, updated_at: new Date().toISOString() };
    PREF_KEYS.forEach((k) => { if (typeof b[k] === 'boolean') row[k] = b[k]; });
    const { data, error } = await supabase.from('notification_prefs').upsert(row, { onConflict: 'user_id' }).select().single();
    if (error) throw error;
    const prefs = { ...DEFAULT_PREFS }; PREF_KEYS.forEach((k) => { if (typeof data[k] === 'boolean') prefs[k] = data[k]; });
    res.json({ ok: true, prefs });
  } catch (err) {
    console.error('[notification prefs put]', err.message);
    res.status(500).json({ ok: false, error: 'Could not save your notification settings.' });
  }
});

// ---------------------------------------------------------------- cron: closing-soon + compliance reminders
let running = false;
export async function runReminders(now = Date.now()) {
  const out = { saved: 0, compliance: 0, created: 0 };
  await pruneClosedSaved(null, now); // tenders closed more than a day ago leave everyone's dashboard
  const soon = new Date(now + 8 * 864e5).toISOString(), nowIso = new Date(now).toISOString();
  for (let from = 0; from < 50000; from += 1000) { // paged: Supabase returns at most 1000 rows per request
    const { data, error } = await supabase.from('saved_tenders').select('user_id, ocid, title, closing_date, status').in('status', ['watching', 'applying']).gt('closing_date', nowIso).lt('closing_date', soon).order('id', { ascending: true }).range(from, from + 999);
    if (error) throw error;
    const rows = [];
    (data || []).forEach((s) => closingRows([s], now).forEach((r) => rows.push({ userId: s.user_id, ...r })));
    out.saved += (data || []).length; out.created += await notifyMany(rows);
    if (!data || data.length < 1000) break;
  }
  const limit = new Date(now + 31 * 864e5).toISOString().slice(0, 10), floor = new Date(now - 31 * 864e5).toISOString().slice(0, 10);
  for (let from = 0; from < 50000; from += 1000) {
    const { data, error } = await supabase.from('compliance_items').select('id, user_id, kind, label, expires_on').not('expires_on', 'is', null).gte('expires_on', floor).lte('expires_on', limit).order('created_at', { ascending: true }).range(from, from + 999);
    if (error) { if (from === 0) console.warn('[reminders] compliance skipped:', error.message); break; }
    const rows = [];
    (data || []).forEach((it) => complianceRows([it], now).forEach((r) => rows.push({ userId: it.user_id, ...r })));
    out.compliance += (data || []).length; out.created += await notifyMany(rows);
    if (!data || data.length < 1000) break;
  }
  return out;
}
async function cron(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || (req.get('x-cron-secret') || req.query.key) !== secret) return res.status(401).json({ error: 'Unauthorized' });
  if (running) return res.json({ started: false, reason: 'already running' });
  running = true;
  try { res.json({ ok: true, ...(await runReminders()) }); }
  catch (e) { console.error('[reminders cron]', e.message); res.status(500).json({ ok: false, error: e.message }); }
  finally { running = false; }
}
notificationsRouter.get('/cron/notifications', cron);
notificationsRouter.post('/cron/notifications', cron);
