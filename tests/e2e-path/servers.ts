/**
 * Local stand-ins for the two hosts the site depends on when it is served under a path:
 *   - hoku.fm (E2E_FRONT_PORT): forwards only BASE_PATH to the app, with the app's own Host header,
 *     as the public site's forwarding rule does. Every other path is a 404 from "hoku.fm".
 *   - Neon Auth (E2E_AUTH_PORT): the few Better Auth endpoints the app uses, on a different host than
 *     the site, setting __Secure- cookies for its own host like the hosted service.
 */
import http from 'node:http'

const APP_PORT = Number(process.env.E2E_WEB_PORT)
const FRONT_PORT = Number(process.env.E2E_FRONT_PORT)
const AUTH_PORT = Number(process.env.E2E_AUTH_PORT)
const BASE = process.env.E2E_BASE_PATH ?? ''

http.createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0]
  if (path !== BASE && !path.startsWith(`${BASE}/`)) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('hoku.fm 404'); return }
  const headers = { ...req.headers, host: `127.0.0.1:${APP_PORT}` }
  const up = http.request({ host: '127.0.0.1', port: APP_PORT, method: req.method, path: req.url, headers }, r => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res) })
  up.on('error', () => { res.writeHead(502); res.end() })
  req.pipe(up)
}).listen(FRONT_PORT, () => console.log(`[e2e-path] hoku.fm stand-in on ${FRONT_PORT}`))

const now = new Date().toISOString()
const user = { id: '10000000-0000-4000-8000-000000000001', email: 'reader@example.com', name: 'Test Reader', emailVerified: true, createdAt: now, updatedAt: now }
const session = { id: 's1', userId: user.id, token: 'tok1', expiresAt: new Date(Date.now() + 864e5).toISOString(), createdAt: now, updatedAt: now }
const P = '__Secure-neon-auth'
const ATTRS = 'Path=/; HttpOnly; Secure; SameSite=None'

http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${AUTH_PORT}`)
  let raw = ''
  for await (const c of req) raw += c
  const body = raw ? JSON.parse(raw) as Record<string, string> : {}
  const cookie = req.headers.cookie ?? ''
  const send = (data: unknown, cookies: string[] = [], status = 200) => {
    res.writeHead(status, {
      'content-type': 'application/json', 'set-cookie': cookies,
      // The hosted service accepts credentialed cross-origin calls from trusted origins.
      'access-control-allow-origin': req.headers.origin ?? '*', 'access-control-allow-credentials': 'true',
      'access-control-allow-headers': String(req.headers['access-control-request-headers'] ?? '*'), 'access-control-allow-methods': '*',
    })
    res.end(JSON.stringify(data))
  }
  const signedIn = [`${P}.session_token=tok1.sig; Max-Age=86400; ${ATTRS}`]
  if (req.method === 'OPTIONS') return send({})
  switch (url.pathname.replace(/^\/auth/, '')) {
    case '/sign-up/email': return send({ token: 'tok1', user }, signedIn)
    case '/sign-in/email':
      if (body.password !== 'correct-password') return send({ message: 'Invalid email or password', code: 'INVALID_EMAIL_OR_PASSWORD' }, [], 401)
      return send({ redirect: false, token: 'tok1', user }, signedIn)
    case '/sign-in/social': return send({ redirect: true, url: `http://127.0.0.1:${AUTH_PORT}/google?cb=${encodeURIComponent(body.callbackURL)}` }, [`${P}.session_challenge=ch1; Max-Age=600; ${ATTRS}`])
    case '/google': {
      const back = new URL(url.searchParams.get('cb')!)
      back.searchParams.set('neon_auth_session_verifier', 'v1')
      res.writeHead(302, { location: back.toString() }); res.end(); return
    }
    case '/get-session':
      if (cookie.includes('session_token=tok1')) return send({ session, user })
      if (url.searchParams.get('neon_auth_session_verifier') === 'v1' && cookie.includes('session_challenge=ch1')) return send({ session, user }, signedIn)
      return send(null)
    case '/sign-out': return send({ success: true }, [`${P}.session_token=; Max-Age=0; ${ATTRS}`])
    default: return send({ message: 'Not found' }, [], 404)
  }
}).listen(AUTH_PORT, '127.0.0.1', () => console.log(`[e2e-path] Neon Auth stand-in on ${AUTH_PORT}`))
