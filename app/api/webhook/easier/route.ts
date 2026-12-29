import { NextRequest, NextResponse } from 'next/server'
import { getServiceDb } from '@/lib/db/service'
import { EVENTS } from '@/lib/analytics-events'
import { captureServerEvent } from '@/lib/analytics-server'
import { handleBillingEvent, type StripeEvent } from '@/lib/billing'
import { verifyEasierEvent } from '@/lib/billing/easier'

/**
 * Events from Easier. Easier Pay checks Stripe's signature, then forwards the event signed with this
 * app's EASIER_WEBHOOK_SECRET. Subscriptions drive app.team and therefore app.entitlements().
 */
export async function POST(request: NextRequest) {
  const secret = process.env.EASIER_WEBHOOK_SECRET?.trim()
  if (!secret) return NextResponse.json({ error: 'Not configured' }, { status: 503 })
  const event = verifyEasierEvent(await request.text(), request.headers.get('x-easier-signature'), secret)
  if (!event) return NextResponse.json({ error: 'Invalid signature' }, { status: 400 })
  if (event.source !== 'pay') return NextResponse.json({ received: true })

  const stripeEvent = event.data as StripeEvent
  if (!stripeEvent?.data?.object) return NextResponse.json({ error: 'Invalid event' }, { status: 400 })
  const db = await getServiceDb()
  const r = await handleBillingEvent(db, stripeEvent)
  if (r.handled && r.teamId && (r.event === 'checkout.session.completed' || r.event === 'customer.subscription.deleted')) {
    const owner = await db.one<{ user_id: string }>(`select user_id from app.team_member where team_id = $1 and role = 'owner' and removed_at is null`, [r.teamId])
    const o = stripeEvent.data.object
    const plan = String(o.metadata?.plan ?? 'pro')
    if (owner && r.event === 'checkout.session.completed') await captureServerEvent(owner.user_id, EVENTS.CHECKOUT_COMPLETED, { tier: plan, amount: (o.amount_total ?? 0) / 100, currency: o.currency ?? 'usd' })
    else if (owner) await captureServerEvent(owner.user_id, EVENTS.SUBSCRIPTION_CANCELLED, { previous_tier: plan })
  }
  return NextResponse.json({ received: true, team: r.teamId })
}
