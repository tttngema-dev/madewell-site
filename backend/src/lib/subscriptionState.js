/**
 * Pure subscription state machine (no imports). One place decides who has Pro.
 * States: 'active' | 'past_due' | 'suspended' | 'cancelled' ('none' = no subscription row).
 * Backend-enforced: the browser only ever displays what this returns.
 */
const DAY = 864e5;
export const STATES = ['active', 'past_due', 'suspended', 'cancelled'];

/** Days of access we keep after a payment is due or failed. Configurable: PAYFAST_GRACE_DAYS (default 3). */
export function graceDays(env = (typeof process !== 'undefined' ? process.env : {})) {
  const n = Number(env && env.PAYFAST_GRACE_DAYS);
  return Number.isFinite(n) && n >= 0 && n <= 30 ? n : 3;
}

const t = (v) => (v ? new Date(v).getTime() : NaN);
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/**
 * effectiveState(row, now, opts) -> { state, pro, graceEndsAt, periodEnd, reason }
 *   row: a `subscriptions` row. now: ms. opts.graceDays overrides the env setting.
 */
export function effectiveState(row, now = Date.now(), opts = {}) {
  if (!row) return { state: 'none', pro: false, graceEndsAt: null, periodEnd: null, reason: 'no_subscription' };
  const end = t(row.current_period_end);
  const periodEnd = iso(end);
  const out = (state, pro, reason, graceEnd) => ({ state, pro, graceEndsAt: iso(graceEnd), periodEnd, reason });
  const status = row.status;

  // Promo codes: unchanged behaviour (free days, or free with no end date)
  if (row.source === 'promo') {
    if (status !== 'active' && status !== 'cancelled') return out('suspended', false, 'promo_inactive');
    if (!Number.isFinite(end)) return status === 'active' ? out('active', true, 'promo_no_end') : out('cancelled', false, 'promo_inactive');
    return end > now ? out(status === 'active' ? 'active' : 'cancelled', true, 'promo_valid') : out('cancelled', false, 'promo_expired');
  }

  // PayFast (any other source is treated the same way)
  const grace = (opts.graceDays != null ? opts.graceDays : graceDays()) * DAY;
  if (status === 'suspended') return out('suspended', false, 'suspended');
  if (!Number.isFinite(end)) return out(status === 'cancelled' ? 'cancelled' : 'suspended', false, 'no_period_end');
  if (status === 'cancelled') return end > now ? out('cancelled', true, 'cancelled_paid_through', null) : out('cancelled', false, 'cancelled_period_over');
  if (status !== 'active' && status !== 'past_due') return out('suspended', false, 'unknown_status');

  const failedAt = t(row.last_failed_at);
  const failed = row.last_payment_status === 'FAILED';
  // grace is counted from whichever is later: the end of the paid period or the failure notice
  const graceStart = Math.max(end, failed && Number.isFinite(failedAt) ? failedAt : 0);
  const graceEnd = graceStart + grace;
  if (status === 'active' && end > now && !failed) return out('active', true, 'paid');
  if (graceEnd > now) return out('past_due', true, failed ? 'payment_failed_in_grace' : 'payment_overdue_in_grace', graceEnd);
  return out('suspended', false, 'grace_over', graceEnd);
}

/** Plain-language help for the account page. Text only; no promises about PayFast retries. */
export function recoveryFor(info) {
  if (info.state === 'past_due') return { action: 'update_card', title: 'Your last payment did not go through', steps: ['Check that your card has funds and has not expired.', 'Log in to PayFast and update your card or payment method on your Made Well Pro subscription.', 'You keep Pro until ' + (info.graceEndsAt || 'the grace period ends') + '. Once a payment succeeds, everything carries on automatically.'] };
  if (info.state === 'suspended') return { action: 'resubscribe', title: 'Pro is paused because no payment was received', steps: ['Your company profile, saved tenders and filled-in documents are safe.', 'Subscribe again to switch Pro back on. It turns on as soon as PayFast confirms the payment.', 'Need help? WhatsApp us on 067 258 1319.'] };
  if (info.state === 'cancelled') return { action: info.pro ? 'resubscribe' : 'resubscribe', title: info.pro ? 'Your subscription will not renew' : 'Your subscription has ended', steps: [info.pro ? 'You keep Pro until ' + (info.periodEnd || 'the end of the paid month') + '.' : 'Subscribe again any time to get Pro back.'] };
  return null;
}
