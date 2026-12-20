# Live Demo Dashboard (`services/dashboard`)

> **TEST MODE ONLY — FAKE MONEY.** No real cards, no real payments. This dashboard is a local sandbox demo tool, not a production operator console.

## What It Is

A single-container Node 20 / Express 5 backend-for-frontend (BFF) serving a static React 18 + Vite (`6.4.6`) client. It lets you:
- Create fake INR payments (`Rs 1`–`Rs 100000`) and choose any simulator scenario.
- Watch payment statuses (`created`, `authorized`, `captured`, `failed`, `refunded`) update live over Server-Sent Events without refreshing.
- Trigger `Capture` (enabled only for `authorized`) and `Refund` (enabled only for `captured`).
- Watch the three LedgerGuard balances (`Clearing`, `Merchant`, `Platform fees`) and the live `Webhooks received` feed (with `Signature verified` status from `merchant-receiver`).

## How to Open

Start the Compose stack (`docs/LOCAL-DEV.md`) and open:

```text
http://127.0.0.1:3001
```

(Port comes from `DASHBOARD_PORT`, default `3001`, published on `127.0.0.1` only.)

## Security Model

- **Merchant API key stays on the server:** On startup the dashboard server bootstraps one demo merchant via `POST /internal/merchants` and registers `http://merchant-receiver:4001/webhooks` via `POST /v1/webhook-endpoints` (the same way `scripts/demo.mjs` does). The merchant API key lives only in server memory and is **never** sent to the browser or logged.
- **No SSRF:** All upstream URLs (`PAYMENTS_BASE_URL`, `LEDGER_BASE_URL`, `RECEIVER_BASE_URL`, `DASHBOARD_WEBHOOK_URL`) come solely from server env vars. No user-supplied URLs or hosts are accepted or forwarded.
- **Browser hardening:** `helmet` sets strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'`). Zero inline scripts or inline styles. `vite` is pinned to `6.4.6` and dev mode binds to `127.0.0.1` only (never `--host`).
- **Rate limits & input validation:** `POST /api/*` and `GET /api/stream` are rate-limited per IP (`DASHBOARD_RATE_LIMIT_PER_MINUTE`, default `120`). Body size is capped at `16 KB`. `:id` parameters require a valid UUID; `amountRupees` requires an integer `1..100000`; `scenario` must match the simulator's allowed list. Errors are generic (no stack traces, no upstream response bodies).
- **Fail-closed startup:** Refuses to start if required URLs or secrets (`PAYMENTS_ADMIN_TOKEN`, `LEDGER_JWT_SECRET`) are missing, too short, or equal `change-me`.

## Known Limits

- **Demo-only, single merchant:** Bootstraps one fresh demo merchant on each container start; there is no user login or multi-tenant switcher.
- **Polling instead of push:** The BFF polls `payments`, `ledger`, and `merchant-receiver` roughly once per second **only while at least one browser is connected** (and emits SSE keep-alive comments every 15 s). If no browser is connected, polling stops.
- **In-memory SSE cap:** Up to `DASHBOARD_MAX_SSE_CLIENTS` (default `20`) concurrent browser streams are accepted (`429` beyond the cap).
- **Global ledger balances:** `Clearing` and `Platform fees` show the live balance of the shared LedgerGuard accounts; `Merchant` shows the dashboard merchant's own payable account.
