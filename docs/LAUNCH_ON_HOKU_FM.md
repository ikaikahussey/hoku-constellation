# Launching at hoku.fm/<path>

The site runs at the root of `constellation.hoku.fm` today. It can also run under a path of hoku.fm.
The path is not decided (`/insiders` or `/intelligence`), so nothing in the code names one: it comes
from `NEXT_PUBLIC_SITE_URL`. Until the steps below are done, no hoku.fm path exists and nothing links to one.

The product name is separate from the path. It stays "HOKU Insider" until the owner decides otherwise.

## How it works

- Visitors use `https://hoku.fm/<path>/…`. hoku.fm forwards that path, unchanged, to
  `https://constellation.hoku.fm/<path>/…`, which is this app.
- `lib/site.ts` takes the path from `NEXT_PUBLIC_SITE_URL`; `next.config.ts` serves the app under it.
- Old `constellation.hoku.fm/…` links redirect (307) to the same page at the new address.
- Plain `<a>`, `<form action>` and `fetch()` need `appPath('/…')`; `next/link`, the router and
  `redirect()` do not. `tests/site-path.test.ts` fails on a missed one.

## Switch-over (example: /insiders)

Do these only once the launch blockers in "Before launch" are cleared.

1. **Neon Auth:** add `https://hoku.fm` to the trusted origins. Keep the existing ones.
2. **Cron paths:** `node scripts/launch/set-base-path.mjs /insiders`, commit, but do not merge yet. A
   production build stops with an error if these paths and `NEXT_PUBLIC_SITE_URL` disagree, so the
   scheduled jobs cannot be lost by doing only one of the two.
3. **Vercel, Production only:** set `NEXT_PUBLIC_SITE_URL=https://hoku.fm/insiders`. Leave it unset for Preview.
4. **Merge** the commit from step 2. The deployment picks up both changes.
5. **hoku.fm:** add the forwarding rule in the hoku.fm repository. It must pass the path through unchanged.
   - Netlify (`netlify.toml`, above the catch-all 404 rule):
     ```toml
     [[redirects]]
       from = "/insiders/*"
       to = "https://constellation.hoku.fm/insiders/:splat"
       status = 200
       force = true
     ```
   - Vercel (`vercel.json`): two `rewrites`, `/insiders` and `/insiders/:path*`, to the same paths on
     `https://constellation.hoku.fm`.
6. **Payment events:** in Easier, set the app's webhook address to
   `https://constellation.hoku.fm/insiders/api/webhook/easier`. An address without the path stops working.
7. **Check:** sign up, sign in with email and with Google, sign out, open `/workspace`, submit a correction,
   and ask a question. The last one matters because the forwarding host limits how long a request may take.
8. **Uptime monitor:** `https://hoku.fm/insiders/api/health`.

Between steps 4 and 5 the site is unreachable from the old links, so do them together.

**To rename the path or go back:** repeat steps 2 to 6 with the new path, or with `/` and
`NEXT_PUBLIC_SITE_URL=https://constellation.hoku.fm`.

Vercel Speed Insights is off under a path, because its script is served from the root of the domain.

## Before launch

- Counsel sign-off: `docs/LEGAL_REVIEW_PACKET.md`.
- Live billing: `docs/PRICING.md`.
- Service keys, backups, monitoring: `docs/OPERATIONS.md`.

## Tests

```
npx playwright test -c playwright.path.config.ts                      # under /insiders, through a hoku.fm stand-in
E2E_BASE_PATH=/intelligence npx playwright test -c playwright.path.config.ts
E2E_BASE_PATH= npx playwright test -c playwright.path.config.ts       # sign-in at a domain root
```
