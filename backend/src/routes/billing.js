/**
 * Made Well Pro: plan status, subscribe (PayFast), promo codes, cancel, and the admin promo-code tools.
 */
import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { supabase } from '../supabase.js';
import { adminRouter } from './admin.js';
import { buildSubscription, cancelPayfastSubscription } from '../payfast.js';
import { notify } from './notifications.js';
import { effectiveState, recoveryFor } from '../lib/subscriptionState.js';
import { PRICE, getSubscription, getTrialDoc, isProRow, checkDocAccess, checkDownload, getFreeDownload, peekExport, recordExport, getFreeExport, PRO_REQUIRED } from '../entitlement.js';

export const billingRouter = Router();

const codeLimits = new Map();
function tooManyCodeTries(userId) {
  const now = Date.now(), arr = (codeLimits.get(userId) || []).filter((t) => now - t < 15 * 60e3);
  arr.push(now); codeLimits.set(userId, arr);
  return arr.length > 8; // 8 guesses per 15 minutes
}

function publicSub(sub) {
  if (!sub) return null;
  return {
    source: sub.source, status: sub.status, promo_code: sub.source === 'promo' ? sub.promo_code : null,
    current_period_end: sub.current_period_end, lifetime: sub.source === 'promo' && !sub.current_period_end,
  };
}

/** The v21 account view: one of Active / Past Due / Suspended / Cancelled, decided on the server (the browser only displays it). */
function stateView(sub) {
  const info = effectiveState(sub);
  const payfast = !!sub && sub.source === 'payfast';
  return {
    state: info.state, state_reason: info.reason, grace_ends_at: info.graceEndsAt,
    next_billing: payfast && info.state === 'active' ? info.periodEnd : null,   // when the next payment is due (PayFast bills monthly)
    last_payment: sub ? { at: sub.last_paid_at || null, status: sub.last_payment_status || (sub.last_paid_at ? 'COMPLETE' : null) } : null,
    can_cancel: payfast && (sub.status === 'active' || sub.status === 'past_due'),
    recovery: recoveryFor(info),
  };
}

// GET /api/billing/status[?ocid=..&doc_url=..]
billingRouter.get('/billing/status', requireAuth, async (req, res) => {
  try {
    const sub = await getSubscription(req.user.id);
    const pro = isProRow(sub);
    const trial = await getTrialDoc(req.user.id);
    const dl = pro ? null : await getFreeDownload(req.user.id);
    const ex = pro ? null : await getFreeExport(req.user.id);
    const out = {
      ok: true, price: PRICE, pro, subscription: publicSub(sub), ...stateView(sub),
      download: { used: !!(dl || ex) }, export: { used: !!(dl || ex) },
      trial: { used: !!trial, doc: trial ? { ocid: trial.ocid, doc_url: trial.doc_url, doc_title: trial.doc_title } : null },
    };
    if (req.query.ocid && req.query.doc_url) {
      out.can_open = pro || !trial || (trial.ocid === String(req.query.ocid) && trial.doc_url === String(req.query.doc_url));
    }
    res.json(out);
  } catch (err) {
    console.error('[billing status]', err.message);
    res.status(500).json({ ok: false, error: 'Could not load your plan. Run backend/sql/subscriptions.sql in Supabase.' });
  }
});

// The answer a free person gets whenever the one free download is not available (used up, or we could not check):
// always the same plain message, never "temporarily unavailable".
const ONLY_PRO = { ...PRO_REQUIRED, reason: 'download', error: 'Only Pro members can download more than once. Go Pro to download and email as many documents as you need.' };

// POST /api/billing/download  { ocid, doc_url, title, dry?, claim? }
//   dry: true  = "may I?" (nothing is used up). Pro people are told {pro:true}. Free people with a download left get {allowed:true}.
billingRouter.post('/billing/download', requireAuth, async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.doc_url) return res.status(400).json({ ok: false, error: 'Missing document.' });
    const r = await checkDownload(req.user.id, b.ocid, b.doc_url, b.title, { claim: !!b.claim, dry: !!b.dry });
    if (r.error) return res.status(402).json({ ...ONLY_PRO, setup_problem: true });
    if (!r.allowed) return res.status(402).json(ONLY_PRO);
    res.json({ ok: true, allowed: true, pro: !!r.pro, claimed: !!b.claim });
  } catch (err) {
    console.error('[billing download]', err.message);
    res.status(402).json({ ...ONLY_PRO, setup_problem: true });
  }
});

// POST /api/billing/export  { ocid, doc_url, dry? }  -> the finished (filled-in) PDF: the same one free download
billingRouter.post('/billing/export', requireAuth, async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.doc_url) return res.status(400).json({ ok: false, error: 'Missing document.' });
    const r = await peekExport(req.user.id, b.ocid, b.doc_url);
    if (r.error) return res.status(402).json({ ...ONLY_PRO, setup_problem: true });
    if (!r.allowed) return res.status(402).json(r.reason === 'doc' ? { ...PRO_REQUIRED, reason: 'doc', error: 'Free accounts can fill in one document. Go Pro to work on more.' } : ONLY_PRO);
    if (b.dry) return res.json({ ok: true, allowed: true, pro: !!r.pro, dry: true });
    const recorded = await recordExport(req.user.id, b.ocid, b.doc_url, 'download');
    if (!recorded) return res.status(402).json(ONLY_PRO);
    res.json({ ok: true, allowed: true, pro: !!r.pro });
  } catch (err) {
    console.error('[billing export]', err.message);
    res.status(402).json({ ...ONLY_PRO, setup_problem: true });
  }
});

// POST /api/billing/subscribe  -> the signed PayFast form the browser posts
billingRouter.post('/billing/subscribe', requireAuth, async (req, res) => {
  try {
    if (!process.env.PAYFAST_MERCHANT_ID || !process.env.PAYFAST_MERCHANT_KEY) return res.status(503).json({ ok: false, error: 'Payments are not set up on the server yet.' });
    const sub = await getSubscription(req.user.id);
    if (isProRow(sub) && sub.source === 'promo' && !sub.current_period_end) return res.status(400).json({ ok: false, error: 'You already have free Pro access with no end date.' });
    if (isProRow(sub) && sub.source === 'payfast' && sub.status === 'active') return res.status(400).json({ ok: false, error: 'You already have an active Pro subscription.' });
    res.json({ ok: true, payment: buildSubscription(req.user) });
  } catch (err) {
    console.error('[billing subscribe]', err.message);
    res.status(500).json({ ok: false, error: 'Could not start the payment. Please try again.' });
  }
});

// POST /api/billing/redeem  { code }
billingRouter.post('/billing/redeem', requireAuth, async (req, res) => {
  try {
    const code = String(req.body?.code || '').trim().slice(0, 40);
    if (!code) return res.status(400).json({ ok: false, error: 'Type your promo code first.' });
    if (tooManyCodeTries(req.user.id)) return res.status(429).json({ ok: false, error: 'Too many tries. Please wait a few minutes and try again.' });
    const { data, error } = await supabase.rpc('redeem_promo', { p_user: req.user.id, p_email: req.user.email || null, p_code: code });
    if (error) throw error;
    if (!data?.ok) return res.status(400).json({ ok: false, error: data?.error || 'That code did not work.' });
    res.json({ ok: true, ends: data.ends, lifetime: !!data.lifetime, days: data.days });
  } catch (err) {
    console.error('[billing redeem]', err.message);
    res.status(500).json({ ok: false, error: 'Could not check the code right now. Run backend/sql/subscriptions.sql in Supabase, then try again.' });
  }
});

// POST /api/billing/cancel  (keeps Pro until the month that is already paid for ends)
billingRouter.post('/billing/cancel', requireAuth, async (req, res) => {
  try {
    const sub = await getSubscription(req.user.id);
    if (!sub || sub.source !== 'payfast' || !['active', 'past_due'].includes(sub.status)) return res.status(400).json({ ok: false, error: 'There is no active subscription to cancel.' });
    if (sub.payfast_token) {
      const ok = await cancelPayfastSubscription(sub.payfast_token);
      if (!ok) return res.status(502).json({ ok: false, error: 'We could not cancel it automatically. You can cancel from your PayFast account, or email us and we will do it straight away.' });
    }
    await supabase.from('subscriptions').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('user_id', req.user.id);
    res.json({ ok: true, ends: sub.current_period_end });
  } catch (err) {
    console.error('[billing cancel]', err.message);
    res.status(500).json({ ok: false, error: 'Could not cancel. Please try again.' });
  }
});

// GET /api/billing/history -> the payments and notices we recorded for this person (newest first)
billingRouter.get('/billing/history', requireAuth, async (req, res) => {
  try {
    const { data, error } = await supabase.from('payments').select('id, payment_status, amount_gross, pf_payment_id, created_at')
      .eq('user_id', req.user.id).order('created_at', { ascending: false }).limit(60);
    if (error) throw error;
    res.json({ ok: true, items: data || [] });
  } catch (err) {
    console.error('[billing history]', err.message);
    res.json({ ok: true, items: [], needs_sql: true }); // table not created yet: show an empty list, not an error
  }
});

// Cron (once an hour is plenty): make the stored status match reality and tell people.
//   a paid month ran out and no payment arrived -> Past Due; grace over -> Suspended (Pro off). A later COMPLETE payment turns it back on.
async function runSubscriptionSweep(now = Date.now()) {
  const { data, error } = await supabase.from('subscriptions').select('*').eq('source', 'payfast').in('status', ['active', 'past_due']).limit(5000);
  if (error) throw error;
  let toPastDue = 0, toSuspended = 0;
  for (const row of data || []) {
    const info = effectiveState(row, now);
    const patch = info.state === 'suspended' ? { status: 'suspended' } : info.state === 'past_due' && row.status === 'active' ? { status: 'past_due' } : null;
    if (!patch) continue;
    const { error: e } = await supabase.from('subscriptions').update({ ...patch, updated_at: new Date(now).toISOString() }).eq('user_id', row.user_id).eq('status', row.status);
    if (e) { console.error('[sub sweep]', row.user_id, e.message); continue; }
    if (patch.status === 'suspended') { toSuspended++; await notify(row.user_id, { kind: 'subscription_suspended', title: 'Pro is paused', body: 'We have not received your payment. Your data is safe. Subscribe again to switch Pro back on.', link: 'dashboard.html', dedupeKey: 'sub-suspended:' + (row.current_period_end || 'x') }); }
    else { toPastDue++; await notify(row.user_id, { kind: 'payment_overdue', title: 'Your Pro payment is overdue', body: 'You keep Pro for a few days. Please check your card on PayFast.', link: 'dashboard.html', dedupeKey: 'sub-overdue:' + (row.current_period_end || 'x') }); }
  }
  return { checked: (data || []).length, toPastDue, toSuspended };
}
async function subscriptionsCron(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || (req.get('x-cron-secret') || req.query.key) !== secret) return res.status(401).json({ error: 'Unauthorized' });
  try { res.json({ ok: true, ...(await runSubscriptionSweep()) }); } catch (e) { console.error('[sub sweep]', e.message); res.status(500).json({ ok: false, error: 'sweep failed' }); }
}
billingRouter.get('/cron/subscriptions', subscriptionsCron);
billingRouter.post('/cron/subscriptions', subscriptionsCron);
export { runSubscriptionSweep };

// ---------------------------------------------------------------------------
// Admin: promo codes + a quick look at subscribers  (protected by the existing admin password)
// ---------------------------------------------------------------------------
const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 30);

adminRouter.get('/admin/pro', async (_req, res) => {
  try {
    const { data: codes, error } = await supabase.from('promo_codes').select('*').order('created_at', { ascending: false }).limit(200);
    if (error) throw error;
    const { data: subs, error: e2 } = await supabase.from('subscriptions').select('*').order('updated_at', { ascending: false }).limit(500);
    if (e2) throw e2;
    const active = (subs || []).filter((r) => isProRow(r));
    const setup = [];
    for (const [t, col] of [['subscriptions', 'user_id'], ['promo_codes', 'code'], ['free_downloads', 'user_id'], ['free_exports', 'user_id'], ['company_profiles', 'csd_number'], ['company_profiles', 'quick_fills']]) {
      const r = await supabase.from(t).select(col).limit(1);
      if (r.error) setup.push(t + (col !== 'user_id' && col !== 'code' ? '.' + col : ''));
    }
    res.json({
      ok: true, price: PRICE, setup_missing: setup,
      counts: { paying: active.filter((r) => r.source === 'payfast' && r.status === 'active').length, promo: active.filter((r) => r.source === 'promo').length, cancelling: active.filter((r) => r.status === 'cancelled').length },
      mrr: active.filter((r) => r.source === 'payfast' && r.status === 'active').length * PRICE,
      codes: codes || [],
      people: (subs || []).slice(0, 60).map((r) => ({ email: r.email, source: r.source, status: r.status, pro: isProRow(r), until: r.current_period_end, code: r.promo_code })),
    });
  } catch (err) { console.error('[admin pro]', err.message); res.status(500).json({ error: err.message }); }
});

adminRouter.post('/admin/promos', async (req, res) => {
  try {
    const b = req.body || {};
    const code = cleanCode(b.code);
    if (code.length < 4) return res.status(400).json({ error: 'The code needs at least 4 letters or numbers.' });
    const days = b.days === '' || b.days == null ? null : Math.max(1, Math.min(3650, parseInt(b.days, 10) || 0));
    if (b.days !== '' && b.days != null && !days) return res.status(400).json({ error: 'Days must be a number.' });
    const max = b.max_uses === '' || b.max_uses == null ? null : Math.max(1, parseInt(b.max_uses, 10) || 0);
    const exp = b.expires_at ? new Date(b.expires_at + 'T23:59:59+02:00') : null;
    if (exp && isNaN(exp)) return res.status(400).json({ error: 'That expiry date is not valid.' });
    const { error } = await supabase.from('promo_codes').insert({ code, days, max_uses: max, expires_at: exp ? exp.toISOString() : null, note: String(b.note || '').slice(0, 120) || null });
    if (error) return res.status(error.code === '23505' ? 409 : 500).json({ error: error.code === '23505' ? 'That code already exists.' : error.message });
    res.json({ ok: true, code });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

adminRouter.post('/admin/promos/:code/active', async (req, res) => {
  const { error } = await supabase.from('promo_codes').update({ active: !!req.body?.active }).eq('code', cleanCode(req.params.code));
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

// Remove a code for good. Everyone who got free Pro from it loses Pro straight away (their saved work stays); the code can no longer be used.
adminRouter.delete('/admin/promos/:code', async (req, res) => {
  try {
    const code = cleanCode(req.params.code);
    if (!code) return res.status(400).json({ error: 'No code given.' });
    const { data: users, error: e1 } = await supabase.from('subscriptions').select('user_id').eq('source', 'promo').eq('promo_code', code);
    if (e1) throw e1;
    const { error: e2 } = await supabase.from('subscriptions').delete().eq('source', 'promo').eq('promo_code', code);
    if (e2) throw e2;
    const { error: e3 } = await supabase.from('promo_codes').delete().eq('code', code); // redemptions go with it
    if (e3) throw e3;
    for (const u of users || []) {
      try { await notify(u.user_id, { kind: 'subscription_ended', title: 'Your free Pro access has ended', body: 'The promo code ' + code + ' is no longer valid. Your saved tenders and documents are safe. You can subscribe to Pro any time.', link: 'dashboard.html', dedupeKey: 'promo-removed:' + code + ':' + u.user_id }); } catch (_) { /* a missed notice must not undo the removal */ }
    }
    res.json({ ok: true, revoked: (users || []).length });
  } catch (err) { console.error('[admin promo delete]', err.message); res.status(500).json({ error: err.message }); }
});

export { checkDocAccess };
