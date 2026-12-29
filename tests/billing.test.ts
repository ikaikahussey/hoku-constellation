/**
 * E6/E10 — team billing through Easier Pay: annual default, free trial, general excise tax on every
 * plan, the nonprofit discount, invoice billing with a PO number, seat changes, and entitlement
 * changes on upgrade, downgrade, and cancellation (including the signed event route).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { createTestDb, type TestDb } from './helpers/pglite'
import { fakeEasier, signEasier } from './helpers/fake-easier'
import { createTeam, inviteMember } from '@/lib/teams'
import { getEntitlements } from '@/lib/entitlements'
import { BillingError, cancelAtPeriodEnd, changePlan, changeSeats, createCheckout, createInvoiceSubscription, createPortalSession, handleBillingEvent, trialDaysFor, type StripeEvent } from '@/lib/billing'
import { easierPay, verifyEasierEvent } from '@/lib/billing/easier'
import { PAID_PLANS, PRICING, TAX_TEXT, unitAmount } from '@/lib/billing/plans'
import { setServiceDbForTests } from '@/lib/db/service'

const SECRET = 'easier_test_secret'
let db: TestDb
beforeAll(async () => { db = await createTestDb() })
afterAll(async () => { setServiceDbForTests(null); await db.end() })
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const team = async (owner: string, name = `Team ${owner}`) => (await createTeam(db, owner, name, { email: `${owner}@example.com` })).id
const row = (id: string) => db.one<{ plan: string; subscription_status: string; seat_count: number; billing_interval: string; collection_method: string; po_number: string | null; is_design_partner: boolean; coupon_code: string | null; stripe_subscription_id: string | null }>(`select * from app.team where id = $1`, [id])
const GET = { label: 'Hawaiʻi GET', percent: 4.712 }

const subEvent = (type: string, id: string, teamId: string, o: { status?: string; plan?: string; interval?: string; seats?: number; coupon?: string } = {}): StripeEvent => ({
  type: `customer.subscription.${type}`,
  data: { object: { id, object: 'subscription', status: o.status ?? 'active', customer: `cus_${id}`, collection_method: 'charge_automatically',
    metadata: { team_id: teamId, plan: o.plan ?? 'pro', interval: o.interval ?? 'year', ...(o.coupon ? { coupon: o.coupon } : {}) }, items: { data: [{ quantity: o.seats ?? 1 }] } } },
})

describe('pricing config', () => {
  it('has the plan prices, annual by default, a 14-day trial and 4.712% tax', () => {
    expect(unitAmount('pro', 'month')).toBe(20000)
    expect(unitAmount('pro', 'year')).toBe(200000)
    expect(unitAmount('reader', 'month')).toBe(1500)
    expect(unitAmount('reader', 'year')).toBeNull()
    expect(PRICING.plans.organization.minSeats).toBe(5)
    expect(PRICING.defaultInterval).toBe('year')
    expect(PRICING.trialDays).toBe(14)
    expect(TAX_TEXT).toBe('4.712% Hawaiʻi general excise tax')
  })
  it('offers one discount, 40% for nonprofits, and nothing free', () => {
    expect(Object.keys(PRICING.coupons)).toEqual(['nonprofit'])
    expect(unitAmount('pro', 'year', 'nonprofit')).toBe(120000)
    expect(unitAmount('pro', 'year', 'design_partner')).toBe(200000)
    for (const c of Object.values(PRICING.coupons)) expect(c.percentOff).toBeLessThan(100)
  })
})

describe('checkout', () => {
  it('sends the plan, seats, discount, trial and tax; owner/admin only', async () => {
    const { pay, requests, last } = fakeEasier()
    const t = await team('co_owner')
    await expect(createCheckout(pay, db, { teamId: t, userId: 'someone_else', email: null, plan: 'pro', seats: 3 })).rejects.toBeInstanceOf(BillingError)
    expect(requests).toHaveLength(0)
    const s = await createCheckout(pay, db, { teamId: t, userId: 'co_owner', email: 'co_owner@example.com', plan: 'pro', seats: 3, coupon: 'nonprofit' })
    expect(s.url).toMatch(/^https:\/\//)
    expect(last('subscribe')).toMatchObject({
      description: 'HOKU Insider Pro, per seat (Nonprofit and newsroom, 40% off)', unitAmountCents: 120000, interval: 'year', currency: 'usd', quantity: 3,
      trialDays: 14, tax: GET, customerEmail: 'co_owner@example.com', reference: `team:${t}`, metadata: { team_id: t, plan: 'pro', interval: 'year', coupon: 'nonprofit' },
    })
    expect((await row(t))!.plan).toBe('free') // nothing changes until the subscription starts
  })
  it('adds the tax to every plan, by card or by invoice', async () => {
    for (const plan of PAID_PLANS) {
      const { pay, requests } = fakeEasier()
      const t = await team(`tax_${plan}`)
      const a = { teamId: t, userId: `tax_${plan}`, email: 'x@example.org', plan, seats: PRICING.plans[plan].minSeats, interval: plan === 'reader' ? 'month' as const : 'year' as const }
      await (PRICING.plans[plan].custom ? createInvoiceSubscription(pay, db, a) : createCheckout(pay, db, a))
      expect(requests[0].body.tax).toEqual(GET)
    }
  })
  it('refuses the old 100% discount, unknown discounts, bad seat counts and plans that are not sold that way', async () => {
    const { pay, requests } = fakeEasier()
    const t = await team('co_owner2')
    const a = { teamId: t, userId: 'co_owner2', email: null }
    await expect(createCheckout(pay, db, { ...a, plan: 'pro', seats: 1, coupon: 'design_partner' })).rejects.toThrow(/discount/)
    await expect(createCheckout(pay, db, { ...a, plan: 'pro', seats: 1, coupon: 'toString' })).rejects.toThrow(/discount/)
    await expect(createCheckout(pay, db, { ...a, plan: 'pro', seats: 0 })).rejects.toThrow(/positive/)
    await expect(createCheckout(pay, db, { ...a, plan: 'gold' as never, seats: 1 })).rejects.toThrow(/Choose a plan/)
    await expect(createCheckout(pay, db, { ...a, plan: 'reader', interval: 'month', seats: 2 })).rejects.toThrow(/single-seat/)
    await expect(createCheckout(pay, db, { ...a, plan: 'reader', seats: 1 })).rejects.toThrow(/not available annually/)
    await expect(createCheckout(pay, db, { ...a, plan: 'organization', seats: 5 })).rejects.toThrow(/invoice billing/)
    expect(requests).toHaveLength(0)
  })
  it('gives one trial per team and per owner', async () => {
    const { pay, last } = fakeEasier()
    const t = await team('trial_owner'), second = await team('trial_owner', 'Second team')
    expect(await trialDaysFor(db, t, 'trial_owner')).toBe(14)
    await handleBillingEvent(db, subEvent('created', 'sub_trial', t, { status: 'trialing' }))
    expect(await getEntitlements(db, 'trial_owner')).toMatchObject({ tier: 'pro' }) // access from the first day
    await handleBillingEvent(db, subEvent('deleted', 'sub_trial', t))
    await createCheckout(pay, db, { teamId: t, userId: 'trial_owner', email: null, plan: 'pro', seats: 1 })
    expect(last('subscribe')).not.toHaveProperty('trialDays')
    expect(await trialDaysFor(db, second, 'trial_owner')).toBe(0)
    expect(await trialDaysFor(db, await team('fresh_owner'), 'fresh_owner')).toBe(14)
  })
})

describe('invoice billing and seat changes', () => {
  it('invoice billing: net-30, PO number, Organization seats, no trial, entitlements follow', async () => {
    const { pay, last } = fakeEasier()
    const t = await team('inv_owner')
    const a = { teamId: t, userId: 'inv_owner', email: 'ap@example.org', plan: 'organization' as const, poNumber: 'PO-7781' }
    await expect(createInvoiceSubscription(pay, db, { ...a, seats: 3 })).rejects.toThrow(/starts at 5 seats/)
    await createInvoiceSubscription(pay, db, { ...a, seats: 6 })
    expect(last('subscribe_invoice')).toMatchObject({ customerEmail: 'ap@example.org', customerName: 'Team inv_owner', daysUntilDue: 30, poNumber: 'PO-7781', unitAmountCents: 200000, quantity: 6, tax: GET })
    expect(last('subscribe_invoice')).not.toHaveProperty('trialDays')
    expect(await row(t)).toMatchObject({ plan: 'organization', subscription_status: 'active', seat_count: 6, billing_interval: 'year', collection_method: 'send_invoice', po_number: 'PO-7781' })
    expect(await getEntitlements(db, 'inv_owner')).toMatchObject({ tier: 'organization', api: true, invoice_billing: true, qa_daily_limit: 300 })
    await expect(createCheckout(pay, db, { teamId: t, userId: 'inv_owner', email: null, plan: 'pro', seats: 1 })).rejects.toThrow(/already has a subscription/)
  })

  it('changes seats and refuses to drop below seats in use', async () => {
    const { pay, last } = fakeEasier()
    const t = await team('seat_owner')
    const { subscriptionId } = await createInvoiceSubscription(pay, db, { teamId: t, userId: 'seat_owner', email: 'x@example.org', plan: 'pro', seats: 2 })
    await inviteMember(db, 'seat_owner', t, 'second@example.org')
    await expect(changeSeats(pay, db, { teamId: t, userId: 'seat_owner', seats: 1 })).rejects.toThrow(/2 seats are in use/)
    await changeSeats(pay, db, { teamId: t, userId: 'seat_owner', seats: 5 })
    expect(last('change_subscription')).toEqual({ subscriptionId, quantity: 5 })
    expect((await row(t))!.seat_count).toBe(5)
  })

  it('upgrade and downgrade change entitlements and keep the discount; portal and cancel work', async () => {
    const { pay, last } = fakeEasier()
    const t = await team('updown')
    const a = { teamId: t, userId: 'updown' }
    const { subscriptionId } = await createInvoiceSubscription(pay, db, { ...a, email: 'x@example.org', plan: 'pro', seats: 1, interval: 'month', coupon: 'nonprofit' })
    expect((await getEntitlements(db, 'updown')).tier).toBe('pro')
    await changePlan(pay, db, { ...a, plan: 'reader', interval: 'month' })
    expect(await getEntitlements(db, 'updown')).toMatchObject({ tier: 'reader', reports: false, qa: false, max_watch_items: 10 })
    await changePlan(pay, db, { ...a, plan: 'pro', interval: 'year' })
    expect(last('change_subscription')).toMatchObject({ subscriptionId, unitAmountCents: 120000, interval: 'year', quantity: 1, metadata: { plan: 'pro', interval: 'year' } })
    expect(await getEntitlements(db, 'updown')).toMatchObject({ tier: 'pro', reports: true })
    expect(await row(t)).toMatchObject({ billing_interval: 'year', coupon_code: 'nonprofit' })
    expect(await createPortalSession(pay, db, a)).toMatch(/^https:\/\//)
    await cancelAtPeriodEnd(pay, db, a)
    expect(last('cancel_subscription')).toEqual({ subscriptionId })
  })
})

describe('events', () => {
  it('a late event never revives a canceled subscription or replaces a live one', async () => {
    const t = await team('late_owner')
    await handleBillingEvent(db, subEvent('created', 'sub_old', t, { seats: 4, coupon: 'nonprofit' }))
    expect(await row(t)).toMatchObject({ plan: 'pro', seat_count: 4, coupon_code: 'nonprofit', is_design_partner: false })
    await handleBillingEvent(db, subEvent('deleted', 'sub_old', t))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect((await handleBillingEvent(db, subEvent('updated', 'sub_old', t))).handled).toBe(false)
    expect((await row(t))!.subscription_status).toBe('canceled')
    await handleBillingEvent(db, subEvent('created', 'sub_new', t, { plan: 'reader', interval: 'month' }))
    await handleBillingEvent(db, subEvent('deleted', 'sub_old', t))
    expect(await row(t)).toMatchObject({ stripe_subscription_id: 'sub_new', plan: 'reader', subscription_status: 'active', billing_interval: 'month', coupon_code: null })
  })

  it('signed route: update, payment failure, and cancellation change entitlements', async () => {
    setServiceDbForTests(db)
    vi.stubEnv('EASIER_WEBHOOK_SECRET', SECRET)
    const { POST } = await import('@/app/api/webhook/easier/route')
    const t = await team('route_owner')
    const call = (event: StripeEvent, header?: string) => {
      const body = JSON.stringify({ id: 'evt_1', source: 'pay', type: event.type, data: event })
      return POST(new Request('http://x/api/webhook/easier', { method: 'POST', body, headers: { 'x-easier-signature': header ?? signEasier(body, SECRET) } }) as never)
    }
    const active = subEvent('updated', 'sub_route', t, { interval: 'month', seats: 2 })
    expect((await call(active, 't=1,v1=forged')).status).toBe(400)
    expect((await row(t))!.plan).toBe('free')
    expect((await call(active)).status).toBe(200)
    expect(await getEntitlements(db, 'route_owner')).toMatchObject({ tier: 'pro' })
    expect((await row(t))!.seat_count).toBe(2)
    await call({ type: 'invoice.payment_failed', data: { object: { id: 'in_1', object: 'invoice', parent: { subscription_details: { subscription: 'sub_route' } } } } })
    expect((await row(t))!.subscription_status).toBe('past_due')
    expect((await getEntitlements(db, 'route_owner')).tier).toBe('free')
    await call(active)
    expect((await getEntitlements(db, 'route_owner')).tier).toBe('pro')
    await call(subEvent('deleted', 'sub_route', t))
    expect((await row(t))!.subscription_status).toBe('canceled')
    expect(await getEntitlements(db, 'route_owner')).toMatchObject({ tier: 'free', reports: false, paid_content: false })
    vi.stubEnv('EASIER_WEBHOOK_SECRET', '')
    expect((await call(active, signEasier('', ''))).status).toBe(503)
  })

  it('rejects old, altered and unsigned events', () => {
    const body = '{"id":"evt","source":"pay","type":"x","data":{}}'
    expect(verifyEasierEvent(body, signEasier(body, SECRET), SECRET)?.id).toBe('evt')
    expect(verifyEasierEvent(body, signEasier(body, SECRET, Date.now() - 10 * 60_000), SECRET)).toBeNull()
    expect(verifyEasierEvent(body + ' ', signEasier(body, SECRET), SECRET)).toBeNull()
    expect(verifyEasierEvent(body, null, SECRET)).toBeNull()
  })
})

describe('Easier Pay client', () => {
  it('says payments are not open when unconfigured, and hides service errors from customers', async () => {
    vi.stubEnv('EASIER_URL', ''); vi.stubEnv('EASIER_TOKEN', '')
    await expect(easierPay('subscribe', {})).rejects.toThrow(/not open yet/)
    vi.stubEnv('EASIER_URL', 'https://easier.test/'); vi.stubEnv('EASIER_TOKEN', 'tok')
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ url: 'https://pay.test' }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await easierPay('subscribe', { a: 1 })).toEqual({ url: 'https://pay.test' })
    expect(fetchMock.mock.calls[0][0]).toBe('https://easier.test/pay/v1/subscribe')
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ authorization: 'Bearer tok' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const res of [new Response(JSON.stringify({ error: { code: 'stripe_not_connected', message: 'Connect a Stripe account' } }), { status: 403 }), new Response('{"status":"pending_approval"}', { status: 202 })]) {
      vi.stubGlobal('fetch', vi.fn(async () => res))
      await expect(easierPay('subscribe', {})).rejects.toThrow(/Nothing was charged/)
    }
  })
})
