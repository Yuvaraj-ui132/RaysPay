# Live Demo Dashboard (`services/dashboard`)

> **TEST MODE ONLY — FAKE MONEY.** No real cards, no real payments. This dashboard is a local sandbox demo tool, not a production operator console.

## Features

- **App shell & navigation:** Left sidebar (`Overview`, `Payments`, `Links`, `Webhooks`, `Ledger`), top bar with live SSE connection pill (`Connected` / `Reconnecting`), persistent `TEST MODE` badge, fake-money banner, and **light/dark theme toggle** (defaults to `prefers-color-scheme`, persisted safely in `localStorage` inside `try/catch`).
- **Payment links (`Links`):** Create reusable hosted links (amount, description, fee payer, optional expiry defaulting to 7 days), list with plain status wording (`Ready to pay`, `Payment in progress`, `Paid`, `Expired`, `Deactivated`), copy URL, open link, deactivate with confirmation dialog, and jump directly to the paid payment. Works in both normal and demo mode (`DEMO_MAX_PAYMENT_LINKS_PER_SESSION=10` and `DEMO_MAX_AMOUNT_RUPEES` cap enforced in demo mode).
- **Overview KPIs:** Live cards computed strictly from the stream (`Captured volume`, `Total payments`, `Success rate` as `captured / (captured + failed)` showing `—` when zero, and `Fees collected` at 2% integer half-up), animated count-ups, and skeleton loading before the first snapshot.
- **Merchant balance:** Live `Merchant payable` card fetched from `rays-payments` `GET /v1/balances` (only on first load, payment changes, or after retry cooldown). Global clearing and platform fee accounts stay internal to LedgerGuard. If `/v1/balances` fails, the UI shows `Balance unavailable` rather than `0` or a stale figure.
- **Payments table & verification drawer:** Status badges with color and icon (pulsing on transition), copyable payment IDs, status filter chips, `Capture`/`Refund` actions enabled only when valid, and a slide-over **verification timeline** stepper (`Created` → `Sent to bank simulator` → `Bank response` → `Captured` → `Ledger posted` → `Webhooks delivered & signature verified` → `Refunded`) derived solely from real stream data without inventing missing timestamps.
- **New payment modal:** Amount in rupees (`1..100000`), simulator scenario picker, and labeled fake payment-method choices (`Test Card (simulator)`, `Test UPI (simulator)`, `Test Netbanking (simulator)` — **no card number inputs**), followed by a live progress sequence driven by real stream callbacks.
- **Webhooks view & toasts:** Live feed with event-type chips, `Signature verified` badge, slide-in animations, toast notifications on new events, and a capped list (`100` entries).

## How to Open

Start the Compose stack (`docs/LOCAL-DEV.md`) and open:

```text
http://127.0.0.1:3001
```

(Port comes from `DASHBOARD_PORT`, default `3001`, published on `127.0.0.1` only.)

## Security Model & CSP

- **Strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'`):** Zero inline scripts, zero inline `style` attributes, zero `<style>` tags, and zero external fonts, CDNs, images, or scripts. All styling uses bundled CSS classes and `data-theme` attributes; a unit test enforces `document.querySelectorAll('[style]').length === 0`.
- **Merchant login & session cookie (`DEMO_MODE=false`):** No shared merchant is bootstrapped at startup and **`PAYMENTS_ADMIN_TOKEN` is removed from the dashboard container**. Merchants sign in (or sign up when `PAYMENTS_AUTH_SIGNUP_ENABLED=true`, default `false`) via `/api/auth/*`. Rays' `rs_test_...` session token is stored strictly in an **`HttpOnly; SameSite=Strict; Path=/`** cookie (`rayspay_session`) and never returned in JSON or logged. Cross-site mutating `/api/*` requests are rejected (`403 CSRF_REJECTED`). Expired, revoked, or disabled sessions clear the cookie and return to the login screen.
- **HTTPS `Secure` cookies (`DASHBOARD_COOKIE_SECURE`):** Defaults to `false` for plain-HTTP `127.0.0.1` local development. **HTTPS deployments must set `DASHBOARD_COOKIE_SECURE=true`** so both login (`rayspay_session`) and demo (`rayspay_demo_session`) cookies include the `Secure` attribute when set and when cleared (`Max-Age=0`).
- **Per-merchant built-in webhook registration:** On login/signup, the dashboard registers the built-in receiver (`DASHBOARD_WEBHOOK_URL`) once for that merchant with its own outgoing secret. Browsers can never supply a webhook URL.
- **Real client IP forwarding (`PAYMENTS_TRUST_PROXY_HOPS=1`):** The dashboard overwrites any browser-supplied `X-Forwarded-For` header with the direct socket peer IP on every request to Rays. **This is safe only while Rays port `8080` stays private** (bound to `127.0.0.1` / internal Docker network, not directly reachable by untrusted clients).
- **`DEMO_MODE=true`:** Unchanged — uses `infra/docker-compose.demo.yml` (which still provides `PAYMENTS_ADMIN_TOKEN` to create/disable temporary demo merchants).
- **No SSRF:** All upstream URLs come solely from server env vars; user-supplied URLs or hosts are never accepted.
- **Input validation & rate limits:** `helmet`, `express-rate-limit` per IP on `/api/*`, `16 KB` body limit, strict UUID/amount/scenario validation, generic errors without stack traces or upstream bodies, fail-closed startup.
- **Accessibility & reduced motion:** Keyboard-accessible controls and rows, visible focus rings, `aria-live` status/toast updates, AA contrast in both light and dark themes, `tabular-nums` for money, and `@media (prefers-reduced-motion: reduce)` disabling/shortening all animations.

## Known Limits

- **KPIs are computed from the last 100 payments of the authenticated merchant.**
- **Default signup off:** `PAYMENTS_AUTH_SIGNUP_ENABLED` defaults to `false`; local secret scripts (`scripts/gen-dev-secrets.*`) set it to `true` for localhost testing. No email verification or password reset yet.
- **Polling instead of push:** The BFF polls `payments`, `GET /v1/balances`, and `merchant-receiver` every `3 s` (`5 s` in demo mode) **only while at least one browser is connected** (and emits SSE keep-alive comments every 15 s).
- **In-memory SSE cap:** Up to `DASHBOARD_MAX_SSE_CLIENTS` (default `20`) concurrent browser streams per merchant context are accepted (`429` beyond the cap).
- **Merchant payable balance:** Shows only the authenticated merchant's own payable account via `GET /v1/balances` on `rays-payments`; the dashboard does not hold `LEDGER_JWT_SECRET` or talk directly to LedgerGuard.
