import type { NextConfig } from "next";
import vercelJson from "./vercel.json";
import { BASE_PATH, SITE_ORIGIN, SITE_URL } from "./lib/site";
import { misplacedCrons } from "./lib/launch/crons";

// Vercel calls the cron paths in vercel.json literally, without adding basePath. Stop a production
// build whose cron paths do not match where the site is served, or every scheduled job would 404.
if (process.env.VERCEL_ENV === 'production') {
  const wrong = misplacedCrons(vercelJson.crons, BASE_PATH);
  if (wrong.length) throw new Error(`vercel.json cron paths do not match NEXT_PUBLIC_SITE_URL (${SITE_URL}): ${wrong.join(', ')}. Run: node scripts/launch/set-base-path.mjs "${BASE_PATH || '/'}"`);
}

const nextConfig: NextConfig = {
  // '' (the default) serves at the domain root; set by the path in NEXT_PUBLIC_SITE_URL.
  basePath: BASE_PATH,
  experimental: {
    serverActions: {
      bodySizeLimit: '10mb',
      // Forms posted from hoku.fm reach this app with its internal host; accept the public one too.
      allowedOrigins: BASE_PATH ? [new URL(SITE_ORIGIN).host] : undefined,
    },
  },
  async redirects() {
    if (!BASE_PATH) return []
    // Once the site lives under a path, old constellation.hoku.fm links go to the new address.
    // Temporary (307) so the path can still change; it also keeps the method and body of POSTs.
    return [
      { source: '/', destination: SITE_URL, basePath: false as const, permanent: false },
      { source: `/:path((?!${BASE_PATH.slice(1)}(?:/|$)|_next/|\\.well-known/).+)`, destination: `${SITE_URL}/:path`, basePath: false as const, permanent: false },
    ]
  },
  serverExternalPackages: ['pg', 'posthog-node', 'unpdf'],
  // lib/render/pdf.ts reads the embedded Arimo faces from disk; include them in every function that renders PDFs.
  outputFileTracingIncludes: {
    '/api/reports/**': ['./node_modules/@fontsource/arimo/files/arimo-latin*-{400,700}-*.woff'],
    '/api/briefings/**': ['./node_modules/@fontsource/arimo/files/arimo-latin*-{400,700}-*.woff'],
    '/api/cron/**': ['./node_modules/@fontsource/arimo/files/arimo-latin*-{400,700}-*.woff'],
    '/workspace/**': ['./node_modules/@fontsource/arimo/files/arimo-latin*-{400,700}-*.woff'],
  },
  async rewrites() {
    // PostHog reverse proxy so ad blockers do not drop events (US cloud).
    return [
      { source: '/ingest/static/:path*', destination: 'https://us-assets.i.posthog.com/static/:path*' },
      { source: '/ingest/:path*', destination: 'https://us.i.posthog.com/:path*' },
    ]
  },
  // PostHog client library requires trailing slashes to be preserved on /ingest
  skipTrailingSlashRedirect: true,
};

export default nextConfig;
