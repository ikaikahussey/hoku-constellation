import { NextResponse, type NextRequest } from 'next/server'
import { getAuth, TEST_SESSION_COOKIE, testAuthEnabled } from '@/lib/auth'
import { publicUrl } from '@/lib/site'

// Next.js 16 `proxy` (formerly middleware). Refreshes the Neon Auth session cookie and requires a
// session for /account, /workspace, and /admin. Staff authorization for /admin is enforced in
// app/admin/layout.tsx against user_account.is_staff, because the proxy cannot query Postgres.
const PROTECTED = ['/account', '/admin', '/workspace']
// Google sign-in returns to /auth/callback with this one-time code; the Neon Auth middleware exchanges
// it for the session cookie.
const OAUTH_VERIFIER = 'neon_auth_session_verifier'

export default async function proxy(request: NextRequest) {
  const { pathname, origin, searchParams } = request.nextUrl
  const finishesOAuth = pathname === '/auth/callback' && searchParams.has(OAUTH_VERIFIER)
  const isProtected = PROTECTED.some(p => pathname === p || pathname.startsWith(`${p}/`))
  if (!isProtected && !finishesOAuth) return NextResponse.next()
  // Offline e2e sessions are verified by getCurrentUser(); the proxy only lets them through.
  if (testAuthEnabled() && request.cookies.get(TEST_SESSION_COOKIE)) return NextResponse.next()
  const base = publicUrl(origin)
  const loginUrl = finishesOAuth ? `${base}/auth/login?error=oauth` : `${base}/auth/login?next=${encodeURIComponent(pathname)}`
  const response = await getAuth().middleware({ loginUrl })(request)
  // The middleware builds its redirects from the request's host. When hoku.fm forwards to this app that
  // host is the internal one, so send the browser back to the public address.
  const location = response.headers.get('location')
  const publicOrigin = new URL(base).origin
  if (location && publicOrigin !== origin && location.startsWith(`${origin}/`)) {
    response.headers.set('location', `${publicOrigin}${location.slice(origin.length)}`)
  }
  return response
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|ingest|api/).*)'],
}
