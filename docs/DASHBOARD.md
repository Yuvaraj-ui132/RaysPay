# Live Demo Dashboard (`services/dashboard`)

> **TEST MODE ONLY — FAKE MONEY.** No real cards, no real payments. This dashboard is a local sandbox demo tool, not a production operator console.

## Features

- **App shell & navigation:** Left sidebar (`Overview`, `Payments`, `Webhooks`, `Ledger`), top bar with live SSE connection pill (`Connected` / `Reconnecting`), persistent `TEST MODE` badge, fake-money banner, and **light/dark theme toggle** (defaults to `prefers-color-scheme`, persisted safely in `localStorage` inside `try/catch`).
- **Overview KPIs:** Live cards computed strictly from the stream (`Captured volume`, `Total payments`, `Success rate` as `captured / (captured + failed)` showing `—` when zero, and `Fees collected` at 2% integer half-up), animated count-ups, and skeleton loading before the first snapshot.
- **Ledger balances:** Live `Clearing`, `Merchant payable`, and `Platform fees` cards with animated number changes and a subtle change flash.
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
- **Merchant API key stays on the server:** Bootstraps one demo merchant and webhook endpoint on startup (same flow as `scripts/demo.mjs`); the API key lives strictly in server memory and is never sent to browsers or logged.
- **No SSRF:** All upstream URLs come solely from server env vars; user-supplied URLs or hosts are never accepted.
- **Input validation & rate limits:** `helmet`, `express-rate-limit` per IP on `/api/*`, `16 KB` body limit, strict UUID/amount/scenario validation, generic errors without stack traces or upstream bodies, fail-closed startup.
- **Accessibility & reduced motion:** Keyboard-accessible controls and rows, visible focus rings, `aria-live` status/toast updates, AA contrast in both light and dark themes, `tabular-nums` for money, and `@media (prefers-reduced-motion: reduce)` disabling/shortening all animations.

## Known Limits

- **KPIs are computed from the last 100 payments of the current demo merchant.**
- **Demo-only, single merchant:** Bootstraps one fresh demo merchant on each container start; there is no user login or multi-tenant switcher.
- **Polling instead of push:** The BFF polls `payments`, `ledger`, and `merchant-receiver` roughly once per second **only while at least one browser is connected** (and emits SSE keep-alive comments every 15 s).
- **In-memory SSE cap:** Up to `DASHBOARD_MAX_SSE_CLIENTS` (default `20`) concurrent browser streams are accepted (`429` beyond the cap).
- **Global ledger balances:** `Clearing` and `Platform fees` show the live balance of the shared LedgerGuard accounts; `Merchant` shows the dashboard merchant's own payable account.
