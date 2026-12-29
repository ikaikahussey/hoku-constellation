/**
 * Team billing (E6) through Easier Pay: seat-based subscriptions (quantity = seats), annual plans by
 * default, a free trial on card checkout, Hawaiʻi general excise tax on every plan, invoice billing
 * (net 30) with PO numbers, discounts, prorated seat changes, the customer portal, and the events
 * that turn a subscription into team entitlements (app.team.plan / subscription_status).
 *
 * Amounts come from config/pricing.json. app.team keeps Stripe's customer and subscription ids,
 * which Easier Pay returns unchanged.
 */
import type { Db } from '@/lib/db/types'
import { getRole, getTeam, seatsUsed, type TeamRow } from '@/lib/teams'
import { PRICING, couponFor, isInterval, isPaidPlan, unitAmount, type Interval, type PaidPlan } from './plans'
import type { EasierPay } from './easier'
import { SITE_URL } from '@/lib/site'

export class BillingError extends Error { constructor(message: string, public status = 400) { super(message) } }

const STATUS: Record<string, string> = {
  active: 'active', trialing: 'trialing', past_due: 'past_due', canceled: 'canceled', unpaid: 'canceled',
  incomplete: 'inactive', incomplete_expired: 'inactive', paused: 'inactive',
}
const LIVE = ['active', 'trialing', 'past_due']

async function requireBillingAdmin(db: Db, teamId: string, userId: string): Promise<TeamRow> {
  const role = await getRole(db, teamId, userId)
  if (role !== 'owner' && role !== 'admin') throw new BillingError('Only the team owner or an admin can manage billing', 403)
  const team = await getTeam(db, teamId)
  if (!team) throw new BillingError('Team not found', 404)
  return team
}

function validateSeats(plan: PaidPlan, seats: number) {
  const cfg = PRICING.plans[plan]
  if (!Number.isInteger(seats) || seats < 1) throw new BillingError('Seats must be a positive whole number')
  if (!cfg.seatBased && seats !== 1) throw new BillingError(`${cfg.name} is a single-seat plan`)
  if (seats < cfg.minSeats) throw new BillingError(`${cfg.name} starts at ${cfg.minSeats} seats`)
}

/** What the customer is buying, as printed on the payment page and invoices. */
function planLine(plan: PaidPlan, interval: Interval, coupon: string | null) {
  if (!isPaidPlan(plan) || !isInterval(interval)) throw new BillingError('Choose a plan')
  const cfg = PRICING.plans[plan]
  const amount = unitAmount(plan, interval, coupon)
  if (amount === null) throw new BillingError(`${cfg.name} is not available ${interval === 'year' ? 'annually' : 'monthly'}`, 409)
  const discount = couponFor(coupon)
  return {
    description: `HOKU Insider ${cfg.name}${cfg.seatBased ? ', per seat' : ''}${discount ? ` (${discount.name}, ${discount.percentOff}% off)` : ''}`,
    unitAmountCents: amount, interval, currency: PRICING.currency,
  }
}

function requireCoupon(key: string | null | undefined): string | null {
  if (key && !couponFor(key)) throw new BillingError('Unknown or unavailable discount')
  return key || null
}

function requireNoSubscription(team: TeamRow) {
  if (team.stripe_subscription_id && LIVE.includes(team.subscription_status)) {
    throw new BillingError('This team already has a subscription; change seats or plan from billing settings', 409)
  }
}

const start = (team: TeamRow, plan: PaidPlan, interval: Interval, seats: number, coupon: string | null) => ({
  ...planLine(plan, interval, coupon), quantity: seats,
  tax: { label: PRICING.tax.label, percent: PRICING.tax.percent },
  reference: `team:${team.id}`,
  metadata: { team_id: team.id, plan, interval, ...(coupon ? { coupon } : {}) },
})

/** Free days on a card checkout: once per team, and once per person across the teams they own. */
export async function trialDaysFor(db: Db, teamId: string, userId: string): Promise<number> {
  if (!PRICING.trialDays) return 0
  const used = await db.one(
    `select 1 from app.team t where t.stripe_subscription_id is not null and (t.id = $1
       or exists (select 1 from app.team_member m where m.team_id = t.id and m.user_id = $2 and m.role = 'owner' and m.removed_at is null)) limit 1`,
    [teamId, userId])
  return used ? 0 : PRICING.trialDays
}

export interface CheckoutArgs { teamId: string; userId: string; email: string | null; plan: PaidPlan; interval?: Interval; seats: number; coupon?: string | null }

/** Card checkout. Returns the hosted payment page; the first charge comes when the trial ends. */
export async function createCheckout(pay: EasierPay, db: Db, a: CheckoutArgs): Promise<{ url: string; id: string }> {
  const team = await requireBillingAdmin(db, a.teamId, a.userId)
  const interval = a.interval ?? PRICING.defaultInterval
  if (!isPaidPlan(a.plan)) throw new BillingError('Choose a plan')
  validateSeats(a.plan, a.seats)
  if (PRICING.plans[a.plan].custom) throw new BillingError('Organization plans are set up with invoice billing; contact us or use invoice billing', 409)
  requireNoSubscription(team)
  const request = start(team, a.plan, interval, a.seats, requireCoupon(a.coupon))
  const trialDays = await trialDaysFor(db, team.id, a.userId)
  const r = await pay<{ url: string; checkoutId: string }>('subscribe', {
    ...request, ...(trialDays ? { trialDays } : {}), ...(a.email ? { customerEmail: a.email } : {}),
    successUrl: `${SITE_URL}/workspace/billing?checkout=success`, cancelUrl: `${SITE_URL}/pricing?checkout=cancelled`,
  })
  return { url: r.url, id: r.checkoutId }
}

export interface InvoiceArgs extends Omit<CheckoutArgs, 'email'> { email: string; poNumber?: string | null }

/** Invoice billing (net 30): emailed invoices with the PO number printed on each. No trial. */
export async function createInvoiceSubscription(pay: EasierPay, db: Db, a: InvoiceArgs): Promise<{ subscriptionId: string }> {
  const team = await requireBillingAdmin(db, a.teamId, a.userId)
  const interval = a.interval ?? PRICING.defaultInterval
  if (!isPaidPlan(a.plan)) throw new BillingError('Choose a plan')
  validateSeats(a.plan, a.seats)
  if (a.plan === 'reader') throw new BillingError('Invoice billing is available on Pro and Organization plans')
  requireNoSubscription(team)
  const coupon = requireCoupon(a.coupon)
  const r = await pay<{ subscriptionId: string; status: string }>('subscribe_invoice', {
    ...start(team, a.plan, interval, a.seats, coupon), customerEmail: a.email, customerName: team.name,
    daysUntilDue: PRICING.invoice.daysUntilDue, ...(a.poNumber ? { poNumber: a.poNumber.slice(0, 30) } : {}),
  })
  await db.query(`update app.team set po_number = $2 where id = $1`, [team.id, a.poNumber ?? null])
  await applySubscription(db, team.id, { id: r.subscriptionId, status: r.status, plan: a.plan, interval, seats: a.seats, coupon, collection: 'send_invoice' })
  return { subscriptionId: r.subscriptionId }
}

/** Change seat count; the difference is prorated on the next invoice. */
export async function changeSeats(pay: EasierPay, db: Db, a: { teamId: string; userId: string; seats: number }): Promise<void> {
  const team = await requireBillingAdmin(db, a.teamId, a.userId)
  if (!team.stripe_subscription_id) throw new BillingError('No subscription to change', 409)
  validateSeats(team.plan === 'free' ? 'pro' : team.plan, a.seats)
  const used = await seatsUsed(db, a.teamId)
  if (a.seats < used) throw new BillingError(`${used} seats are in use (members and pending invitations); remove members first`, 409)
  const r = await pay<{ status: string }>('change_subscription', { subscriptionId: team.stripe_subscription_id, quantity: a.seats })
  await applySubscription(db, team.id, { id: team.stripe_subscription_id, status: r.status, seats: a.seats })
}

/** Switch plan or interval (upgrade/downgrade), prorated. The team keeps its discount. */
export async function changePlan(pay: EasierPay, db: Db, a: { teamId: string; userId: string; plan: PaidPlan; interval: Interval }): Promise<void> {
  const team = await requireBillingAdmin(db, a.teamId, a.userId)
  if (!team.stripe_subscription_id) throw new BillingError('No subscription to change', 409)
  if (!isPaidPlan(a.plan)) throw new BillingError('Choose a plan')
  const seats = a.plan === 'reader' ? 1 : Math.max(team.seat_count, PRICING.plans[a.plan].minSeats)
  validateSeats(a.plan, seats)
  if (a.plan === 'reader' && (await seatsUsed(db, a.teamId)) > 1) throw new BillingError('Reader is single-seat; remove other members first', 409)
  const r = await pay<{ status: string }>('change_subscription', {
    subscriptionId: team.stripe_subscription_id, ...planLine(a.plan, a.interval, team.coupon_code), quantity: seats,
    metadata: { plan: a.plan, interval: a.interval },
  })
  await applySubscription(db, team.id, { id: team.stripe_subscription_id, status: r.status, plan: a.plan, interval: a.interval, seats })
}

export async function cancelAtPeriodEnd(pay: EasierPay, db: Db, a: { teamId: string; userId: string }): Promise<void> {
  const team = await requireBillingAdmin(db, a.teamId, a.userId)
  if (!team.stripe_subscription_id) throw new BillingError('No subscription to cancel', 409)
  await pay('cancel_subscription', { subscriptionId: team.stripe_subscription_id })
}

export async function createPortalSession(pay: EasierPay, db: Db, a: { teamId: string; userId: string }): Promise<string> {
  const team = await requireBillingAdmin(db, a.teamId, a.userId)
  if (!team.stripe_subscription_id) throw new BillingError('No billing account yet', 409)
  return (await pay<{ url: string }>('portal', { subscriptionId: team.stripe_subscription_id, returnUrl: `${SITE_URL}/workspace/billing` })).url
}

// ------------------------------------------------------------------------------------------------ events

interface SubscriptionState {
  id: string; status: string; plan?: PaidPlan | null; interval?: Interval | null; seats?: number | null
  coupon?: string | null; collection?: string | null; customer?: string | null
}

/**
 * Write a subscription onto its team. Events can arrive late or out of order, so a canceled
 * subscription stays canceled, and one that is not the team's own never replaces a live one.
 */
async function applySubscription(db: Db, teamId: string, s: SubscriptionState): Promise<boolean> {
  const r = await db.query(
    `update app.team set
       plan = coalesce($2, plan), subscription_status = $3, seat_count = greatest(1, coalesce($4, seat_count)),
       billing_interval = coalesce($5, billing_interval), collection_method = coalesce($6, collection_method),
       stripe_subscription_id = $7, stripe_customer_id = coalesce($8, stripe_customer_id),
       coupon_code = case when stripe_subscription_id is distinct from $7 then $9 else coalesce($9, coupon_code) end
     where id = $1 and case when stripe_subscription_id = $7
       then subscription_status <> 'canceled' or $3 = 'canceled'
       else stripe_subscription_id is null or ($3 <> 'canceled' and not subscription_status = any($10::text[])) end`,
    [teamId, s.plan ?? null, STATUS[s.status] ?? 'inactive', s.seats ?? null, s.interval ?? null, s.collection ?? null, s.id, s.customer ?? null, s.coupon ?? null, LIVE])
  return r.rowCount > 0
}

/** The parts of Stripe's objects that billing reads. */
interface StripeObject {
  id: string; object?: string; status?: string; customer?: string | { id: string } | null; metadata?: Record<string, string> | null
  collection_method?: string; amount_total?: number | null; currency?: string | null
  items?: { data?: Array<{ quantity?: number }> }
  parent?: { subscription_details?: { subscription?: string | { id: string } | null } | null } | null
}
export interface StripeEvent { type: string; data: { object: StripeObject } }

export interface EventOutcome { handled: boolean; teamId: string | null; event: string }

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === 'string' ? v : v?.id ?? null)
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export async function handleBillingEvent(db: Db, event: StripeEvent): Promise<EventOutcome> {
  const o = event.data.object
  const meta = o.metadata ?? {}
  const teamId = UUID.test(meta.team_id ?? '') ? meta.team_id : null
  switch (event.type) {
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      if (!teamId) return { handled: false, teamId: null, event: event.type }
      const applied = await applySubscription(db, teamId, {
        id: o.id, status: event.type === 'customer.subscription.deleted' ? 'canceled' : o.status ?? '',
        plan: isPaidPlan(meta.plan) ? meta.plan : null, interval: isInterval(meta.interval) ? meta.interval : null,
        seats: o.items?.data?.[0]?.quantity ?? null, coupon: meta.coupon || null, collection: o.collection_method ?? null, customer: idOf(o.customer),
      })
      if (!applied) console.warn(`[billing] ${event.type} for ${o.id} left team ${teamId} unchanged`)
      return { handled: applied, teamId, event: event.type }
    }
    case 'invoice.payment_failed': {
      const team = await db.one<{ id: string }>(
        `update app.team set subscription_status = 'past_due' where stripe_subscription_id = $1 and subscription_status in ('active', 'trialing') returning id`,
        [idOf(o.parent?.subscription_details?.subscription)])
      return { handled: !!team, teamId: team?.id ?? null, event: event.type }
    }
    // The subscription's own event sets the plan; the route records the completed checkout.
    case 'checkout.session.completed':
      return { handled: !!teamId, teamId, event: event.type }
    default:
      return { handled: false, teamId: null, event: event.type }
  }
}
