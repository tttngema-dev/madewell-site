# PayFast notes (v21)

## What was and was NOT verified
The official PayFast documentation (developers.payfast.co.za / doc.payfast.co.za) is a JavaScript-rendered site and could not be read from the build environment. So:

* **Not verified against the official docs:** the complete list of `payment_status` values, and **how PayFast retries a failed recurring payment** (how many times, how many days apart). **No retry schedule is encoded anywhere in this code.**
* **Handled (the values v20 already relied on, plus the ones PayFast integrations commonly receive):** `COMPLETE`, `FAILED`, `PENDING`, `CANCELLED`. Any other value is recorded in the `payments` table and changes nothing.
* **Please check these two pages yourself before going live:** the ITN page and the Recurring Billing page on developers.payfast.co.za, and adjust `PAYFAST_GRACE_DAYS` to suit what they say.

## How a notification is treated
| payment_status | What we do |
|---|---|
| COMPLETE | Record it once (duplicate protection), add a month, status Active. If the person was Past Due/Suspended, access is restored and a "payment received" notification is created. |
| PENDING | Recorded, nothing changes. |
| FAILED | Recorded, status Past Due, notification created. **Pro continues** until the grace period ends. |
| CANCELLED | Recorded, status Cancelled. Pro continues until the paid month ends. |
| anything else | Recorded, nothing changes. |

## Grace period
`PAYFAST_GRACE_DAYS` (default 3, max 30). Counted from the later of: end of the paid period, or the failed-payment notice. After it, the state becomes **Suspended** and Pro features are refused by the backend. The sweep endpoint `GET/POST /api/cron/subscriptions?key=CRON_SECRET` (run it hourly with your cron service) writes Past Due / Suspended to the database and creates notifications. Access decisions do not depend on the sweep: `effectiveState()` works it out on every request.

## Security that is unchanged from v20
Signature check on every ITN, server-to-PayFast validation call, amount check on COMPLETE, entitlements enforced only on the backend.

## Creator programme (v22)
- A flat R150 commission is created only inside the verified COMPLETE branch of the subscription ITN (after PayFast's server confirmation, the amount check and the duplicate-payment check). The commission row is keyed by the PayFast payment id, so the same payment can never pay twice.
- Refunds / chargebacks: PayFast's exact status names for these were NOT verified (see above). The ITN handler reverses a commission when the status contains REFUND, CHARGEBACK or REVERS, but you should confirm the real names and test with the PayFast sandbox. Until then, use "Reverse" on the commission in the admin page (POST /api/admin/commissions/:id/reverse) after any refund.
- The 30-day window is measured from the customer's first COMPLETE payment in the `payments` table.
