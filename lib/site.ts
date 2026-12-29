/**
 * Where the site lives. NEXT_PUBLIC_SITE_URL is the single source of truth and may carry a path:
 *   https://constellation.hoku.fm   → served at the root of its own domain
 *   https://hoku.fm/<path>          → served under that path (Next.js basePath, set in next.config.ts)
 * Moving or renaming the path is a change of that one value plus `scripts/launch/set-base-path.mjs`
 * (cron paths). See docs/LAUNCH_ON_HOKU_FM.md.
 */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://constellation.hoku.fm').trim().replace(/\/+$/, '')

/** Path part of SITE_URL without a trailing slash: '' at a domain root, '/insiders' under a path. */
export const BASE_PATH = new URL(SITE_URL).pathname.replace(/\/+$/, '')

export const SITE_ORIGIN = new URL(SITE_URL).origin

/**
 * Prefixes an app path with BASE_PATH. Needed for plain <a>, <form action> and fetch(); next/link,
 * useRouter and redirect() add the prefix themselves and must be given the bare path.
 */
export const appPath = (path: string) => `${BASE_PATH}${path}`

/**
 * Public URL prefix for redirects built from a request. Under a path, hoku.fm forwards requests here
 * and the request's own host is the internal one, so the configured URL is used. At a domain root the
 * request's origin is kept, which lets preview deployments redirect to themselves.
 */
export const publicUrl = (requestOrigin: string) => (BASE_PATH ? SITE_URL : requestOrigin)
