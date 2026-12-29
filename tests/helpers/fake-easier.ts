/**
 * In-memory Easier Pay for billing tests. It records every request, so tests can assert exactly what
 * would be sent, and signs events the way Easier does.
 */
import { createHmac } from 'node:crypto'
import type { EasierPay, PayOp } from '@/lib/billing/easier'

let seq = 0

export function fakeEasier() {
  const requests: Array<{ op: PayOp; body: Record<string, unknown> }> = []
  const pay = (async (op: PayOp, body: Record<string, unknown>) => {
    requests.push({ op, body })
    switch (op) {
      case 'subscribe': return { checkoutId: `cs_${++seq}`, url: 'https://checkout.stripe.test/session' }
      case 'subscribe_invoice': return { subscriptionId: `sub_${++seq}`, status: 'active' }
      case 'portal': return { url: 'https://billing.stripe.test/portal' }
      default: return { subscriptionId: body.subscriptionId, status: 'active' }
    }
  }) as EasierPay
  const last = (op: PayOp) => requests.filter(r => r.op === op).at(-1)?.body
  return { pay, requests, last }
}

export function signEasier(payload: string, secret: string, at = Date.now()) {
  const t = Math.floor(at / 1000)
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')}`
}
