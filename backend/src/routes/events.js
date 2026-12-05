/**
 * Privacy-conscious product analytics. Strict allowlist of event names and property keys; search text is never stored.
 * (The older /api/track visit funnel in admin.js is unchanged.)
 */
import { Router } from 'express';
import { optionalAuth } from '../middleware/auth.js';
import { supabase } from '../supabase.js';
import { adminRouter } from './admin.js';
import { cleanEvents, validAnon, summarize } from '../lib/events.js';

export const eventsRouter = Router();
const hits = new Map();
const limited = (ip) => { const now = Date.now(), h = (hits.get(ip) || []).filter((t) => now - t < 6e5); h.push(now); hits.set(ip, h); return h.length > 80; }; // 80 calls / 10 min / IP

eventsRouter.post('/events', async (req, res) => {
  res.status(204).end(); // never make the page wait, never report an error to it
  try {
    const b = req.body || {};
    if (limited(req.ip)) return;
    const evs = cleanEvents(b.events);
    if (!evs.length) return;
    const anon = validAnon(b.anon) ? b.anon : null;
    await new Promise((r) => optionalAuth(req, res, r)); // user_id only when a valid sign-in token came with it
    const user_id = (req.user && req.user.id) || null;
    if (!anon && !user_id) return;
    const { error } = await supabase.from('events').insert(evs.map((e) => ({ name: e.name, anon_id: anon, user_id, props: e.props })));
    if (error) console.error('[events]', error.message);
  } catch (err) { console.error('[events]', err.message); }
});

/** Server-side events (payments etc.). Best effort, never throws. */
export async function recordEvent(name, { userId = null, props = {} } = {}) {
  try {
    const [e] = cleanEvents([{ name, props }]);
    if (!e || !userId) return;
    await supabase.from('events').insert({ name: e.name, user_id: userId, props: e.props });
  } catch (_) { /* analytics must never break payments */ }
}

// Admin (protected by the existing admin password: adminRouter.use('/admin', auth) runs first)
adminRouter.get('/admin/analytics', async (req, res) => {
  try {
    const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
    const since = new Date(Date.now() - days * 864e5).toISOString();
    let rows = [];
    for (let i = 0; i < 50; i++) {
      const { data, error } = await supabase.from('events').select('name, anon_id, user_id, created_at').gte('created_at', since).order('created_at', { ascending: true }).range(i * 1000, i * 1000 + 999);
      if (error) throw new Error(error.message);
      rows = rows.concat(data); if (data.length < 1000) break;
    }
    let failed = 0;
    const f = await supabase.from('payments').select('id', { count: 'exact', head: true }).eq('payment_status', 'FAILED').gte('created_at', since);
    if (!f.error) failed = f.count || 0;
    res.json({ ok: true, ...summarize(rows, { days, failedPayments: failed }) });
  } catch (err) { console.error('[admin analytics]', err.message); res.status(500).json({ error: err.message }); }
});
