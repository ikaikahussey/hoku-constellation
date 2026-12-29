/**
 * Easier Pay client. The app holds no payment keys: it asks Easier Pay for checkouts and
 * subscription changes, and Easier Pay passes Stripe's events back to /api/webhook/easier, signed.
 * EASIER_URL, EASIER_TOKEN and EASIER_WEBHOOK_SECRET come from the Easier service.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

export type PayOp = 'subscribe' | 'subscribe_invoice' | 'change_subscription' | 'cancel_subscription' | 'portal'

/** One request to Easier Pay. Injected into lib/billing so tests can record what would be sent. */
export type EasierPay = <T>(op: PayOp, body: Record<string, unknown>) => Promise<T>

export class EasierPayError extends Error {
  constructor(message: string, public status = 502, public code = 'error') { super(message) }
}

const env = (name: string) => process.env[name]?.trim() ?? ''

export const paymentsConfigured = () => !!env('EASIER_URL') && !!env('EASIER_TOKEN')

/** The live client. Customers see a plain message; the cause goes to the server log. */
export const easierPay: EasierPay = async <T>(op: PayOp, body: Record<string, unknown>) => {
  if (!paymentsConfigured()) throw new EasierPayError('Payments are not open yet. Please check back soon.', 503, 'not_configured')
  const unavailable = 'We could not reach the payment service. Nothing was charged. Please try again in a few minutes.'
  let res: Response
  try {
    res = await fetch(`${env('EASIER_URL').replace(/\/+$/, '')}/pay/v1/${op}`, {
      method: 'POST', headers: { authorization: `Bearer ${env('EASIER_TOKEN')}`, 'content-type': 'application/json' },
      body: JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(20_000),
    })
  } catch (e) {
    console.error(`[billing] Easier Pay ${op} failed: ${(e as Error).name}`)
    throw new EasierPayError(unavailable, 502, 'unreachable')
  }
  const json = await res.json().catch(() => null) as { error?: { code?: string; message?: string } } | null
  // 202 means the token needs a person's approval first; the app's own token never should.
  if (res.status !== 200 || !json) {
    const code = json?.error?.code ?? `http_${res.status}`
    console.error(`[billing] Easier Pay ${op} refused: ${code} ${json?.error?.message ?? ''}`)
    throw new EasierPayError(unavailable, 502, code)
  }
  return json as T
}

/** An event Easier forwards to the app; `data` is the Stripe event as Stripe sent it. */
export interface EasierEvent { id: string; source: string; type: string; data: unknown }

/** Checks the x-easier-signature header ("t=…,v1=…", HMAC-SHA256 of "t.body") and parses the event. */
export function verifyEasierEvent(raw: string, header: string | null, secret: string, now = Date.now()): EasierEvent | null {
  if (!secret) return null
  const parts = (header ?? '').split(',').map(p => p.trim().split('='))
  const t = parts.find(([k]) => k === 't')?.[1]
  if (!t || !/^\d+$/.test(t) || Math.abs(now / 1000 - Number(t)) > 300) return null
  const expected = Buffer.from(createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex'))
  const ok = parts.filter(([k]) => k === 'v1').some(([, v]) => {
    const got = Buffer.from(v ?? '')
    return got.length === expected.length && timingSafeEqual(got, expected)
  })
  if (!ok) return null
  try { return JSON.parse(raw) as EasierEvent } catch { return null }
}
