# HOKU Insider pricing and the checklist for live payments

Prices, the free trial, the tax and discounts live in `config/pricing.json` and nowhere else. Checkout sends those amounts to Easier Pay, which creates the subscription in Stripe. Nothing is created by hand in Stripe, so changing the config changes what new customers pay. Existing subscriptions keep their price until the team changes plan.

## Plans

| Plan | Price before tax | Seats | Includes |
|---|---|---|---|
| Reader | $15/month | 1 | Entity and bill pages; money, lobbying, property, and ethics records; alerts on up to 10 watch items. No client reports and no Q&A. |
| Pro | $200/seat/month or $2,000/seat/year (annual is the default on the pricing page) | 1+ | Everything in E1–E5 and E7: unlimited watchlists and alerts, client reports, briefings and dossiers, Ask HOKU Insider (100 questions per seat per day), and CSV/PDF/ICS exports |
| Organization | Custom; list price $2,000/seat/year | 5+ | Pro, plus 300 questions per seat per day, API and bulk export, custom letterhead, invoice billing (net 30 with PO numbers), and priority support |

- **Tax.** 4.712% Hawaiʻi general excise tax is added to every plan for every customer, wherever they are. It is a line of its own on the payment page and invoices. Owner decision, December 29, 2026.
- **Trial.** Card checkout starts with 14 free days: once per team, and once per person across the teams they own. The card is saved at checkout and first charged when the trial ends. Set `trialDays` to 0 to turn it off; the wording on the home, sign-up, pricing and billing pages follows. Invoice billing has no trial.
- **Discount.** Nonprofits and newsrooms get 40% off for as long as they subscribe. The customer picks it at checkout and eligibility is checked afterward. There are no promotion codes.

**Owner decision still open.** The Organization list price of $2,000/seat/year is a placeholder until the owner confirms it.

## Billing mechanics (implemented in `lib/billing`)

- **Easier Pay.** `lib/billing/easier.ts` calls Easier Pay with the app's token. The app holds no Stripe keys. Without `EASIER_URL` and `EASIER_TOKEN`, checkout says that payments are not open yet.
- **Seats.** A team's seats equal the subscription quantity. Active members plus pending invitations may not exceed it. Seat and plan changes are prorated on the next invoice.
- **Invoice billing.** Pro and Organization only, due in 30 days. The PO number prints on every invoice.
- **Customer portal.** Cards and invoices are managed in Stripe's portal. `/workspace/billing` links to it.
- **Events.** Easier Pay forwards Stripe's subscription events to `/api/webhook/easier`, signed with `EASIER_WEBHOOK_SECRET`. They set `plan`, `subscription_status`, `seat_count`, `billing_interval`, and `collection_method` on `app.team`, and entitlements follow through `app.entitlements()`. A failed payment sets the team to `past_due`, which drops access until payment succeeds.

## Checklist for live payments (owner)

- [ ] The Easier service is running with subscriptions, and its Stripe account has passed Stripe's identity check.
- [ ] The app is connected to Easier. Connecting writes `EASIER_URL`, `EASIER_TOKEN` and `EASIER_WEBHOOK_SECRET` to Vercel production. Redeploy afterward.
- [ ] The app's webhook address in Easier is `https://constellation.hoku.fm/api/webhook/easier`.
- [ ] **Stripe, customer portal** (Settings → Billing → Customer portal): turn on invoice history, payment method updates, and cancellation at period end. Leave quantity changes and plan switching off, because those go through `/workspace/billing`. Save once.
- [ ] **Stripe, emails** (Settings → Billing → Subscriptions and emails): turn on the reminder before a trial ends and the failed payment email.
- [ ] **Stripe, invoices:** set the footer to "HOKU Insider · Hoku.fm".
- [ ] Confirm the Organization list price.
- [ ] **Try it:** start one monthly Reader trial with a real card. The payment page should show nothing due today, $15 a month and the 4.712% tax. Confirm that the team shows Reader and `trialing` in `/workspace/billing`, then cancel.
