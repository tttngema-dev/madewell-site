/**
 * Authenticated account routes: company profile + saved tenders
 */
import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { pruneClosedSaved } from '../lib/savedPrune.js';
import { isPastGrace } from '../lib/closedGrace.js';
import { supabase } from '../supabase.js';

const router = Router();

router.get('/account/profile', requireAuth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('company_profiles')
      .select('*')
      .eq('id', req.user.id)
      .maybeSingle();
    if (error) throw error;
    res.json({ ok: true, profile: data || null, email: req.user.email });
  } catch (err) {
    console.error('[profile get]', err.message);
    res.status(500).json({ ok: false, error: 'Could not load profile' });
  }
});

router.put('/account/profile', requireAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const row = {
      id: req.user.id,
      registered_name: body.registered_name ?? null,
      cipc_number: body.cipc_number ?? null,
      trading_name: body.trading_name ?? null,
      address_line1: body.address_line1 ?? null,
      address_line2: body.address_line2 ?? null,
      city: body.city ?? null,
      province: body.province ?? null,
      postal_code: body.postal_code ?? null,
      contact_email: body.contact_email ?? req.user.email,
      contact_phone: body.contact_phone ?? null,
      directors: body.directors ?? [],
      tax_number: body.tax_number ?? null,
      vat_number: body.vat_number ?? null,
      banking: body.banking ?? {},
      industries: body.industries ?? [],
      bbbee_level: body.bbbee_level ?? null,
      cidb_grade: body.cidb_grade ?? null,
      cidb_number: body.cidb_number ?? null,
      updated_at: new Date().toISOString(),
    };
    // newer columns: only written when the form sent them, so older forms never wipe them
    const extra = {};
    if (body.csd_number !== undefined) extra.csd_number = String(body.csd_number || '').trim().slice(0, 40) || null;
    let { data, error } = await supabase.from('company_profiles').upsert({ ...row, ...extra }, { onConflict: 'id' }).select().single();
    let needsSql = false;
    if (error && /csd_number|quick_fills/i.test(error.message || '')) { // SQL not run yet: save everything else rather than fail
      needsSql = true;
      ({ data, error } = await supabase.from('company_profiles').upsert(row, { onConflict: 'id' }).select().single());
    }
    if (error) throw error;
    res.json({ ok: true, profile: data, needs_sql: needsSql });
  } catch (err) {
    console.error('[profile put]', err.message);
    res.status(500).json({ ok: false, error: err.message || 'Could not save profile' });
  }
});

// Quick-fill items people add themselves (a label and a value), kept for good
router.put('/account/quickfills', requireAuth, async (req, res) => {
  try {
    const items = (Array.isArray(req.body && req.body.items) ? req.body.items : []).slice(0, 40)
      .map((x) => ({ id: String((x && x.id) || Math.random().toString(36).slice(2, 10)).slice(0, 20), label: String((x && x.label) || '').trim().slice(0, 40), value: String((x && x.value) || '').trim().slice(0, 400) }))
      .filter((x) => x.label && x.value);
    const { error } = await supabase.from('company_profiles').upsert({ id: req.user.id, quick_fills: items, updated_at: new Date().toISOString() }, { onConflict: 'id' });
    if (error) {
      if (/quick_fills/i.test(error.message || '')) return res.status(500).json({ ok: false, error: 'Quick-fill needs one more setup step. Run backend/sql/run_this_once.sql in Supabase.' });
      throw error;
    }
    res.json({ ok: true, items });
  } catch (err) {
    console.error('[quickfills put]', err.message);
    res.status(500).json({ ok: false, error: 'Could not save that. Please try again.' });
  }
});

router.get('/account/saved', requireAuth, async (req, res) => {
  try {
    await pruneClosedSaved(req.user.id);
    const { data, error } = await supabase
      .from('saved_tenders')
      .select('*')
      .eq('user_id', req.user.id)
      .order('closing_date', { ascending: true, nullsFirst: false });
    if (error) throw error;
    res.json({ ok: true, items: (data || []).filter((s) => !isPastGrace(s.closing_date)) });
  } catch (err) {
    console.error('[saved get]', err.message);
    res.status(500).json({ ok: false, error: 'Could not load saved tenders' });
  }
});

const STATUSES = ['watching', 'applying', 'submitted', 'won', 'lost'];
const CHECK_KEYS = /^[a-z0-9_]{1,40}$/;
function cleanChecklist(c) {
  const out = {};
  if (!c || typeof c !== 'object' || Array.isArray(c)) return out;
  for (const [k, v] of Object.entries(c).slice(0, 40)) if (CHECK_KEYS.test(k)) out[k] = !!v;
  return out;
}

// Saving the same tender twice never makes two rows (unique user+ocid) and never resets the status, notes or checklist.
router.post('/account/saved', requireAuth, async (req, res) => {
  try {
    const { ocid, title, buyer, closing_date, status, documents, province, ref_no, notes, checklist, reminder_days } = req.body || {};
    if (!ocid || typeof ocid !== 'string' || ocid.length > 120) return res.status(400).json({ ok: false, error: 'ocid required' });
    const docs = Array.isArray(documents)
      ? documents.slice(0, 100).filter((d) => d && d.url).map((d) => ({
          id: d.id ?? null, title: String(d.title || 'Document').slice(0, 300),
          url: String(d.url), format: d.format || '', datePublished: d.datePublished || null,
        }))
      : null;
    const { data: existing, error: exErr } = await supabase.from('saved_tenders').select('id').eq('user_id', req.user.id).eq('ocid', ocid).maybeSingle();
    if (exErr) throw exErr;
    const base = { title: title || null, buyer: buyer || null, closing_date: closing_date || null };
    const extra = {};
    if (province) extra.province = String(province).slice(0, 40);
    if (ref_no) extra.ref_no = String(ref_no).slice(0, 80);
    let result;
    const tryWrite = async (withExtra) => {
      const fields = { ...base, ...(withExtra ? extra : {}), ...(docs ? { documents: docs } : {}) };
      if (existing) return supabase.from('saved_tenders').update(fields).eq('id', existing.id).eq('user_id', req.user.id).select().single();
      const row = { user_id: req.user.id, ocid, ...fields, status: STATUSES.includes(status) ? status : 'watching' };
      if (typeof notes === 'string') row.notes = notes.slice(0, 4000);
      if (checklist) row.checklist = cleanChecklist(checklist);
      if (Number.isInteger(reminder_days) && reminder_days >= 0 && reminder_days <= 60) row.reminder_days = reminder_days;
      return supabase.from('saved_tenders').insert(row).select().single();
    };
    result = await tryWrite(true);
    // Columns that arrive with v21_core.sql / documents may not exist yet: still save the tender.
    if (result.error && /documents|province|ref_no|checklist|reminder_days/i.test(result.error.message || '')) {
      result = await (async () => {
        const fields = { ...base };
        if (existing) return supabase.from('saved_tenders').update(fields).eq('id', existing.id).eq('user_id', req.user.id).select().single();
        return supabase.from('saved_tenders').insert({ user_id: req.user.id, ocid, ...fields, status: STATUSES.includes(status) ? status : 'watching' }).select().single();
      })();
    }
    if (result.error && result.error.code === '23505') { // two taps at once: the other one won, return that row
      const { data } = await supabase.from('saved_tenders').select('*').eq('user_id', req.user.id).eq('ocid', ocid).maybeSingle();
      if (data) return res.json({ ok: true, item: data, existing: true });
    }
    if (result.error) throw result.error;
    res.json({ ok: true, item: result.data, existing: !!existing });
  } catch (err) {
    console.error('[saved post]', err.message);
    res.status(500).json({ ok: false, error: err.message || 'Could not save tender' });
  }
});

router.patch('/account/saved/:id', requireAuth, async (req, res) => {
  try {
    const id = req.params.id;
    const b = req.body || {};
    const updates = {};
    if (b.status != null) {
      if (!STATUSES.includes(b.status)) return res.status(400).json({ ok: false, error: 'Unknown status' });
      updates.status = b.status;
    }
    if (b.notes != null) updates.notes = String(b.notes).slice(0, 4000);
    if (b.checklist != null) updates.checklist = cleanChecklist(b.checklist);
    if (b.reminder_days !== undefined) {
      if (b.reminder_days === null) updates.reminder_days = null;
      else if (Number.isInteger(b.reminder_days) && b.reminder_days >= 0 && b.reminder_days <= 60) updates.reminder_days = b.reminder_days;
      else return res.status(400).json({ ok: false, error: 'Reminder must be 0 to 60 days' });
    }
    if (!Object.keys(updates).length) return res.status(400).json({ ok: false, error: 'Nothing to update' });
    updates.updated_at = new Date().toISOString();
    let { data, error } = await supabase.from('saved_tenders').update(updates).eq('id', id).eq('user_id', req.user.id).select().maybeSingle();
    if (error && /checklist|reminder_days|updated_at/i.test(error.message || '')) {
      if (updates.checklist !== undefined && Object.keys(updates).every((k) => ['checklist', 'updated_at', 'reminder_days'].includes(k))) {
        return res.status(500).json({ ok: false, needs_sql: true, error: 'Saving the checklist needs one more setup step: run backend/sql/v21_core.sql in Supabase.' });
      }
      delete updates.checklist; delete updates.reminder_days; delete updates.updated_at;
      ({ data, error } = await supabase.from('saved_tenders').update(updates).eq('id', id).eq('user_id', req.user.id).select().maybeSingle());
    }
    if (error) throw error;
    if (!data) return res.status(404).json({ ok: false, error: 'Not found' });
    res.json({ ok: true, item: data });
  } catch (err) {
    console.error('[saved patch]', err.message);
    res.status(500).json({ ok: false, error: 'Could not update' });
  }
});

router.delete('/account/saved/:id', requireAuth, async (req, res) => {
  try {
    const { error } = await supabase
      .from('saved_tenders')
      .delete()
      .eq('id', req.params.id)
      .eq('user_id', req.user.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    console.error('[saved delete]', err.message);
    res.status(500).json({ ok: false, error: 'Could not remove' });
  }
});

router.get('/account/saved/ocid/:ocid', requireAuth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('saved_tenders')
      .select('id, status')
      .eq('user_id', req.user.id)
      .eq('ocid', req.params.ocid)
      .maybeSingle();
    if (error) throw error;
    res.json({ ok: true, saved: !!data, item: data });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'Lookup failed' });
  }
});

export { router as accountRouter };
