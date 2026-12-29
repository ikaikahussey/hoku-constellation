/**
 * Plan catalog read from config/pricing.json: prices, trial, tax and discounts live in config, not
 * code. Checkout sends these amounts to Easier Pay with each request, so there are no price or
 * coupon ids to configure.
 */
import pricing from '@/config/pricing.json'

export type PaidPlan = 'reader' | 'pro' | 'organization'
export type Interval = 'month' | 'year'

export interface PlanConfig {
  name: string; tagline: string; seatBased: boolean; minSeats: number; custom?: boolean
  prices: Partial<Record<Interval, { amount: number }>>; features: string[]
}

export const PRICING = pricing as unknown as {
  currency: string; defaultInterval: Interval; trialDays: number
  /** Added to every plan for every customer. `label` prints on invoices, `name` is used in sentences. */
  tax: { label: string; name: string; percent: number }
  invoice: { daysUntilDue: number }
  plans: Record<PaidPlan, PlanConfig>
  coupons: Record<string, { name: string; percentOff: number }>
}

export const PAID_PLANS = Object.keys(PRICING.plans) as PaidPlan[]

export const isPaidPlan = (v: unknown): v is PaidPlan => typeof v === 'string' && Object.hasOwn(PRICING.plans, v)
export const isInterval = (v: unknown): v is Interval => v === 'month' || v === 'year'
export const couponFor = (key: string | null | undefined) => (key && Object.hasOwn(PRICING.coupons, key) ? PRICING.coupons[key] : null)

/** Cents per unit before tax, after the discount. Null when the plan is not sold at that interval. */
export function unitAmount(plan: PaidPlan, interval: Interval, coupon?: string | null): number | null {
  const amount = PRICING.plans[plan]?.prices[interval]?.amount
  if (amount === undefined) return null
  return Math.round(amount * (100 - (couponFor(coupon)?.percentOff ?? 0)) / 100)
}

export const formatUsd = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`

/** "4.712% Hawaiʻi general excise tax" */
export const TAX_TEXT = `${PRICING.tax.percent}% ${PRICING.tax.name}`
