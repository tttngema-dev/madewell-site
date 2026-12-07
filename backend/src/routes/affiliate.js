// Creator Partner Programme: referral capture, creator dashboard, admin tools, and the hook PayFast calls after a payment.
// Rules live in lib/affiliate.js (tested). Tables: backend/sql/v22_affiliates.sql.
import { Router } from 'express';
import { supabase } from '../supabase.js';
import { requireAuth } from '../middleware/auth.js';
import { auth as adminAuth } from './admin.js';
import { normalizeCode, commissionFor, viewStatus, totals, canAttribute, payoutDue, cleanPayout, readPayout, COMMISSION_CENTS, WINDOW_DAYS, HOLD_DAYS, MIN_PAYOUT_CENTS } from '../lib/affiliate.js';
import { notify } from './notifications.js';

export const affiliateRouter = Router();
const NEEDS_SQL = 'The creator programme is not set up yet. Run backend/sql/v22_affiliates.sql in Supabase.';
const missing = (e) => e && (e.code === '42P01' || /affiliate/i.test(e.message || '') && /does not exist|relation|schema cache/i.test(e.message || ''));
const fail = (res, err, what) => { console.error('[affiliate ' + what + ']', err.message); res.status(missing(err) ? 503 : 500).json({ ok: false, error: missing(err) ? NEEDS_SQL : 'Something went wrong. Please try again.' }); };

const hits = new Map();
const limited = (ip, max) => { const now = Date.now(), h = (hits.get(ip) || []).filter((t) => now - t < 6e5); h.push(now); hits.set(ip, h); return h.length > max; };

async function approvedByCode(raw) {
  const code = normalizeCode(raw); if (!code) return null;
  const { data, error } = await supabase.from('affiliates').select('id,user_id,code,status').eq('code', code).maybeSingle();
  if (error) throw error;
  return data && data.status === 'approved' ? data : null;
}

// ---------------------------------------------------------------- public: does this code exist? (for the "creator code" box)
affiliateRouter.get('/affiliate/lookup', async (req, res) => {
  if (limited(req.ip, 60)) return res.status(429).json({ ok: false, error: 'Too many tries. Please wait a few minutes.' });
  try { res.json({ ok: true, valid: !!(await approvedByCode(req.query.code)) }); } catch (e) { fail(res, e, 'lookup'); }
});

// ---------------------------------------------------------------- public: somebody opened a creator's link (counted once per browser)
affiliateRouter.post('/affiliate/click', async (req, res) => {
  res.status(204).end();
  try {
    if (limited(req.ip, 120)) return;
    const a = await approvedByCode(req.body && req.body.code); if (!a) return;
    await supabase.from('affiliate_clicks').insert({ affiliate_id: a.id });
  } catch (e) { console.warn('[affiliate click]', e.message); }
});

// ---------------------------------------------------------------- signed in: attach this customer to a creator (once, for good)
affiliateRouter.post('/affiliate/attribute', requireAuth, async (req, res) => {
  try {
    const source = req.body && req.body.source === 'code' ? 'code' : 'link';
    const a = await approvedByCode(req.body && req.body.code);
    if (!a) return res.json({ ok: true, attributed: false, reason: 'unknown_code' });
    const [{ data: existing }, { data: paid }, { data: mine }] = await Promise.all([
      supabase.from('affiliate_referrals').select('user_id').eq('user_id', req.user.id).maybeSingle(),
      supabase.from('payments').select('id').eq('user_id', req.user.id).eq('payment_status', 'COMPLETE').limit(1),
      supabase.from('affiliates').select('id').eq('user_id', req.user.id).maybeSingle(),
    ]);
    const owner = await supabase.auth.admin.getUserById(a.user_id).then((r) => r.data && r.data.user && r.data.user.email).catch(() => null);
    const verdict = canAttribute({ affiliate: { ...a, email: owner }, user: req.user, alreadyReferred: !!existing, hasPaid: !!(paid && paid.length) });
    if (!verdict.ok) return res.json({ ok: true, attributed: false, reason: verdict.reason });
    const { error } = await supabase.from('affiliate_referrals').insert({ user_id: req.user.id, affiliate_id: a.id, code: a.code, source });
    if (error && error.code !== '23505') throw error;
    res.json({ ok: true, attributed: !error, reason: error ? 'already_referred' : undefined });
  } catch (e) { fail(res, e, 'attribute'); }
});

// ---------------------------------------------------------------- creator: apply, dashboard, payout details
affiliateRouter.post('/affiliate/apply', requireAuth, async (req, res) => {
  try {
    const b = req.body || {};
    const code = normalizeCode(b.code), name = String(b.display_name || '').trim().slice(0, 60), pay = cleanPayout(b.payout);
    if (!name) return res.status(400).json({ ok: false, error: 'Please enter the name you go by.' });
    if (!pay.ok) return res.status(400).json({ ok: false, error: pay.error });
    if (!code) return res.status(400).json({ ok: false, error: 'Your code must be 4 to 20 letters or numbers, with no spaces.' });
    if (b.agree !== true) return res.status(400).json({ ok: false, error: 'Please tick the box to accept the creator terms.' });
    const { data: have } = await supabase.from('affiliates').select('id').eq('user_id', req.user.id).maybeSingle();
    if (have) return res.status(409).json({ ok: false, error: 'You have already applied.' });
    const { error } = await supabase.from('affiliates').insert({ user_id: req.user.id, code, display_name: name, payout_details: pay.value, agreed_terms_at: new Date().toISOString() });
    if (error && error.code === '23505') return res.status(409).json({ ok: false, error: 'That code is taken. Please choose another one.' });
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) { fail(res, e, 'apply'); }
});

affiliateRouter.patch('/affiliate/me', requireAuth, async (req, res) => {
  try {
    const pay = cleanPayout(req.body && req.body.payout);
    if (!pay.ok) return res.status(400).json({ ok: false, error: pay.error });
    const { error } = await supabase.from('affiliates').update({ payout_details: pay.value }).eq('user_id', req.user.id);
    if (error) throw error; res.json({ ok: true });
  } catch (e) { fail(res, e, 'patch'); }
});

async function dashboardFor(a, now = Date.now()) {
  const [clicks, refs, comms, pays] = await Promise.all([
    supabase.from('affiliate_clicks').select('id', { count: 'exact', head: true }).eq('affiliate_id', a.id),
    supabase.from('affiliate_referrals').select('user_id', { count: 'exact', head: true }).eq('affiliate_id', a.id),
    supabase.from('affiliate_commissions').select('id,gross_cents,commission_cents,status,eligible_at,created_at,paid_at,reverse_reason').eq('affiliate_id', a.id).order('created_at', { ascending: false }).limit(200),
    supabase.from('affiliate_payouts').select('id,amount_cents,reference,created_at').eq('affiliate_id', a.id).order('created_at', { ascending: false }).limit(50),
  ]);
  for (const r of [clicks, refs, comms, pays]) if (r.error) throw r.error;
  const list = comms.data || [];
  return {
    clicks: clicks.count || 0, registrations: refs.count || 0, paid_subscribers: list.filter((c) => c.status !== 'reversed').length,
    totals: totals(list, now), payout: { min_cents: MIN_PAYOUT_CENTS, due_cents: payoutDue(list, now).cents },
    commissions: list.slice(0, 50).map((c) => ({ id: c.id, date: c.created_at, gross_cents: c.gross_cents, commission_cents: c.commission_cents, status: viewStatus(c, now), payable_from: c.eligible_at, note: c.reverse_reason || null })),
    payouts: pays.data || [],
  };
}

affiliateRouter.get('/affiliate/me', requireAuth, async (req, res) => {
  try {
    const { data: a, error } = await supabase.from('affiliates').select('id,code,display_name,status,payout_details,created_at').eq('user_id', req.user.id).maybeSingle();
    if (error) throw error;
    const terms = { commission_cents: COMMISSION_CENTS, window_days: WINDOW_DAYS, hold_days: HOLD_DAYS, min_payout_cents: MIN_PAYOUT_CENTS };
    if (!a) return res.json({ ok: true, affiliate: null, terms });
    a.payout = readPayout(a.payout_details);
    res.json({ ok: true, affiliate: a, terms, ...(a.status === 'approved' ? { stats: await dashboardFor(a) } : {}) });
  } catch (e) { fail(res, e, 'me'); }
});

// ---------------------------------------------------------------- called by PayFast's ITN handler after a verified successful payment
export async function recordAffiliateCommission({ userId, paymentKey, grossRand, paidAt = Date.now() }) {
  try {
    const { data: ref, error } = await supabase.from('affiliate_referrals').select('affiliate_id').eq('user_id', userId).maybeSingle();
    if (error) { if (!missing(error)) console.warn('[affiliate commission]', error.message); return null; }
    if (!ref || !paymentKey) return null;
    const { data: aff } = await supabase.from('affiliates').select('id,status,user_id').eq('id', ref.affiliate_id).maybeSingle();
    if (!aff || aff.status === 'suspended' || aff.user_id === userId) return null;
    const { data: first } = await supabase.from('payments').select('created_at').eq('user_id', userId).eq('payment_status', 'COMPLETE').order('created_at', { ascending: true }).limit(1);
    const c = commissionFor({ grossRand, paidAt, firstPaidAt: first && first[0] ? first[0].created_at : paidAt });
    if (!c.eligible) return { skipped: c.reason };
    const { error: insErr } = await supabase.from('affiliate_commissions').insert({ affiliate_id: aff.id, referral_user_id: userId, payment_key: String(paymentKey).slice(0, 80), gross_cents: c.grossCents, commission_cents: c.cents, eligible_at: c.eligibleAt });
    if (insErr && insErr.code === '23505') return { skipped: 'already recorded' };
    if (insErr) { console.error('[affiliate commission]', insErr.message); return null; }
    await notify(aff.user_id, { kind: 'affiliate_commission', title: 'You earned a commission', body: 'A customer you referred just paid. R' + (c.cents / 100).toFixed(2) + ' will be payable after the ' + HOLD_DAYS + '-day holding period.', link: 'creators.html', dedupeKey: 'aff:' + paymentKey }).catch(() => {});
    return { cents: c.cents };
  } catch (e) { console.error('[affiliate commission]', e.message); return null; }
}

/** A refund or chargeback arrived for this payment: take the commission back (or flag it if it was already paid out). */
export async function reverseAffiliateCommission(paymentKey, reason) {
  try {
    if (!paymentKey) return null;
    const { data: c } = await supabase.from('affiliate_commissions').select('id,status').eq('payment_key', String(paymentKey).slice(0, 80)).maybeSingle();
    if (!c || c.status === 'reversed') return null;
    const note = c.status === 'paid' ? (reason || 'Refunded') + ' (already paid out: to be recovered)' : (reason || 'Refunded');
    await supabase.from('affiliate_commissions').update({ status: 'reversed', reversed_at: new Date().toISOString(), reverse_reason: note }).eq('id', c.id);
    return { id: c.id, wasPaid: c.status === 'paid' };
  } catch (e) { console.error('[affiliate reverse]', e.message); return null; }
}

// ---------------------------------------------------------------- admin (same password as the admin page)
affiliateRouter.use('/admin/affiliates', adminAuth);
affiliateRouter.use('/admin/commissions', adminAuth);

affiliateRouter.get('/admin/affiliates', async (_req, res) => {
  try {
    const { data: affs, error } = await supabase.from('affiliates').select('id,user_id,code,display_name,status,payout_details,created_at').order('created_at', { ascending: false }).limit(500);
    if (error) throw error;
    const out = [];
    for (const a of affs || []) {
      const email = await supabase.auth.admin.getUserById(a.user_id).then((r) => r.data && r.data.user && r.data.user.email).catch(() => null);
      out.push({ ...a, payout: readPayout(a.payout_details), email, stats: a.status === 'approved' || a.status === 'suspended' ? await dashboardFor(a) : null });
    }
    res.json({ ok: true, items: out });
  } catch (e) { fail(res, e, 'admin list'); }
});

affiliateRouter.post('/admin/affiliates/:id/status', async (req, res) => {
  try {
    const status = req.body && req.body.status;
    if (!['approved', 'suspended', 'pending'].includes(status)) return res.status(400).json({ ok: false, error: 'Bad status' });
    const { data, error } = await supabase.from('affiliates').update({ status }).eq('id', req.params.id).select('user_id,code').maybeSingle();
    if (error) throw error;
    if (data && status === 'approved') await notify(data.user_id, { kind: 'affiliate_approved', title: 'You are in: creator programme approved', body: 'Your code ' + data.code + ' is live. Open the creator dashboard to get your link.', link: 'creators.html', dedupeKey: 'aff-approved:' + req.params.id }).catch(() => {});
    res.json({ ok: true });
  } catch (e) { fail(res, e, 'admin status'); }
});

// Record an EFT payout: marks every approved commission of this creator as paid. Needs at least R200 approved.
affiliateRouter.post('/admin/affiliates/:id/payout', async (req, res) => {
  try {
    const reference = String((req.body && req.body.reference) || '').trim().slice(0, 80);
    if (!reference) return res.status(400).json({ ok: false, error: 'Enter the payment reference first.' });
    const { data: list, error } = await supabase.from('affiliate_commissions').select('id,commission_cents,status,eligible_at').eq('affiliate_id', req.params.id).eq('status', 'pending');
    if (error) throw error;
    const due = payoutDue(list || []);
    if (!due.ok) return res.status(400).json({ ok: false, error: 'Less than R' + (MIN_PAYOUT_CENTS / 100) + ' is approved so far (R' + (due.cents / 100).toFixed(2) + '). Nothing to pay yet.' });
    const { data: p, error: pe } = await supabase.from('affiliate_payouts').insert({ affiliate_id: req.params.id, amount_cents: due.cents, reference }).select('id').single();
    if (pe) throw pe;
    const { error: ue } = await supabase.from('affiliate_commissions').update({ status: 'paid', paid_at: new Date().toISOString(), payout_id: p.id }).in('id', due.ids).eq('status', 'pending');
    if (ue) throw ue;
    res.json({ ok: true, paid_cents: due.cents });
  } catch (e) { fail(res, e, 'admin payout'); }
});

affiliateRouter.post('/admin/commissions/:id/reverse', async (req, res) => {
  try {
    const reason = String((req.body && req.body.reason) || 'Reversed by admin').slice(0, 120);
    const { error } = await supabase.from('affiliate_commissions').update({ status: 'reversed', reversed_at: new Date().toISOString(), reverse_reason: reason }).eq('id', req.params.id);
    if (error) throw error; res.json({ ok: true });
  } catch (e) { fail(res, e, 'admin reverse'); }
});
