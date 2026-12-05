/**
 * Compliance-document tracker: tax, B-BBEE, CSD, CIDB... with the expiry dates people type in.
 * Everything here is user-entered. We never claim an item has been verified by an authority.
 */
import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { supabase } from '../supabase.js';
import { complianceStatus, cleanItem, DISCLAIMER, KINDS } from '../lib/compliance.js';

export const complianceRouter = Router();
const MAX_ITEMS = 50;
const shape = (r) => ({ ...r, ...complianceStatus(r), entered_by_user: true });
const setup = 'Run backend/sql/v21_compliance.sql in Supabase.';

complianceRouter.get('/account/compliance', requireAuth, async (req, res) => {
  try {
    const { data, error } = await supabase.from('compliance_items').select('*').eq('user_id', req.user.id).order('expires_on', { ascending: true, nullsFirst: false }).limit(MAX_ITEMS);
    if (error) throw error;
    res.json({ ok: true, items: (data || []).map(shape), kinds: KINDS, max: MAX_ITEMS, disclaimer: DISCLAIMER });
  } catch (err) { console.error('[compliance get]', err.message); res.status(500).json({ ok: false, error: 'Could not load your compliance documents. ' + setup }); }
});

complianceRouter.post('/account/compliance', requireAuth, async (req, res) => {
  try {
    const c = cleanItem(req.body);
    if (!c.ok) return res.status(400).json({ ok: false, error: c.error });
    const { count, error: ce } = await supabase.from('compliance_items').select('id', { count: 'exact', head: true }).eq('user_id', req.user.id);
    if (ce) throw ce;
    if ((count || 0) >= MAX_ITEMS) return res.status(400).json({ ok: false, error: `You can track up to ${MAX_ITEMS} documents. Remove one first.` });
    const { data, error } = await supabase.from('compliance_items').insert({ user_id: req.user.id, ...c.value }).select().single();
    if (error) throw error;
    res.json({ ok: true, item: shape(data) });
  } catch (err) { console.error('[compliance post]', err.message); res.status(500).json({ ok: false, error: 'Could not save it. ' + setup }); }
});

complianceRouter.put('/account/compliance/:id', requireAuth, async (req, res) => {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ ok: false, error: 'Bad id.' });
    const c = cleanItem(req.body);
    if (!c.ok) return res.status(400).json({ ok: false, error: c.error });
    const { data, error } = await supabase.from('compliance_items').update({ ...c.value, updated_at: new Date().toISOString() }).eq('id', req.params.id).eq('user_id', req.user.id).select().maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ ok: false, error: 'Not found.' });
    res.json({ ok: true, item: shape(data) });
  } catch (err) { console.error('[compliance put]', err.message); res.status(500).json({ ok: false, error: 'Could not update it.' }); }
});

complianceRouter.delete('/account/compliance/:id', requireAuth, async (req, res) => {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ ok: false, error: 'Bad id.' });
    const { error } = await supabase.from('compliance_items').delete().eq('id', req.params.id).eq('user_id', req.user.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) { console.error('[compliance delete]', err.message); res.status(500).json({ ok: false, error: 'Could not remove it.' }); }
});
