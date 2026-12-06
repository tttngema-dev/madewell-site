// Creator Partner Programme rules. Pure functions (no database), so they can be tested without any setup.
export const COMMISSION_RATE = 0.5;            // 50% of the payment
export const WINDOW_DAYS = 30;                 // only payments inside the customer's first 30 days earn commission
export const HOLD_DAYS = 14;                   // a commission becomes payable 14 days after the payment
export const MIN_PAYOUT_CENTS = 20000;         // R200
const DAY = 864e5;

/** "tenderwithsam " -> "TENDERWITHSAM". null when it is not 4-20 letters/digits. */
export function normalizeCode(raw) {
  const c = String(raw ?? '').trim().toUpperCase();
  return /^[A-Z0-9]{4,20}$/.test(c) ? c : null;
}

/**
 * What a successful payment earns.
 * grossRand: amount paid (e.g. 199). paidAt / firstPaidAt: when this payment and the customer's FIRST successful payment happened.
 * Only the first 30 days count, measured from the first successful payment (not from the day they clicked the link).
 */
export function commissionFor({ grossRand, paidAt, firstPaidAt }) {
  const gross = Math.round(Number(grossRand) * 100);
  if (!Number.isFinite(gross) || gross <= 0) return { eligible: false, reason: 'no amount' };
  const paid = new Date(paidAt).getTime(), first = new Date(firstPaidAt ?? paidAt).getTime();
  if (!Number.isFinite(paid) || !Number.isFinite(first)) return { eligible: false, reason: 'bad date' };
  if (paid - first >= WINDOW_DAYS * DAY) return { eligible: false, reason: 'after the first 30 days' };
  return { eligible: true, grossCents: gross, cents: Math.floor(gross * COMMISSION_RATE), eligibleAt: new Date(paid + HOLD_DAYS * DAY).toISOString() };
}

/** What the creator sees for one commission: pending (holding period) | approved (can be paid out) | paid | reversed */
export function viewStatus(c, now = Date.now()) {
  if (c.status === 'reversed') return 'reversed';
  if (c.status === 'paid') return 'paid';
  return new Date(c.eligible_at).getTime() <= now ? 'approved' : 'pending';
}

export function totals(commissions, now = Date.now()) {
  const t = { pending: 0, approved: 0, paid: 0, reversed: 0, earned: 0 };
  for (const c of commissions || []) { const s = viewStatus(c, now); t[s] += c.commission_cents; }
  t.earned = t.pending + t.approved + t.paid;
  return t;
}

/** May this customer be attached to this creator? */
export function canAttribute({ affiliate, user, alreadyReferred, hasPaid }) {
  if (!affiliate || affiliate.status !== 'approved') return { ok: false, reason: 'unknown_code' };
  if (alreadyReferred) return { ok: false, reason: 'already_referred' };           // one customer, one creator
  if (affiliate.user_id === user.id) return { ok: false, reason: 'own_code' };      // no commission on your own subscription
  if (affiliate.email && user.email && String(affiliate.email).toLowerCase() === String(user.email).toLowerCase()) return { ok: false, reason: 'own_code' };
  if (hasPaid) return { ok: false, reason: 'already_paid' };                        // a customer who already pays cannot be claimed afterwards
  return { ok: true };
}

/** Can this creator be paid now? Needs the minimum amount of approved commission. */
export function payoutDue(commissions, now = Date.now()) {
  const due = (commissions || []).filter((c) => viewStatus(c, now) === 'approved');
  const cents = due.reduce((n, c) => n + c.commission_cents, 0);
  return { ids: due.map((c) => c.id), cents, ok: cents >= MIN_PAYOUT_CENTS };
}
