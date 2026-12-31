# "Try Demo" Mode (`DEMO_MODE=true`)

> **LOCALHOST & TEST MODE ONLY — PRETEND MONEY.** Never enter real card numbers, real UPI IDs, or real bank details, and never expose this mode on a public deployment.

By default, **`DEMO_MODE=false`** and the dashboard behaves identically to before (one shared demo merchant bootstrapped at startup).

## Running Demo Mode

```bash
docker compose --env-file .env -f infra/docker-compose.yml -f infra/docker-compose.demo.yml up -d --build --wait
```

Open `http://127.0.0.1:3001` (also works on phone-sized viewports) and click **Try demo**.

To switch back to default single-merchant mode:

```bash
docker compose --env-file .env -f infra/docker-compose.yml up -d --build --wait
```

## How Isolation & Security Work

- **Per-visitor temporary merchant:** `POST /api/demo/start` creates a new merchant named `Rayspay Demo Session <id>` with its own API key, webhook endpoint, and per-merchant outgoing signing secret registered with the built-in `merchant-receiver` **only**. The browser can never supply a webhook URL or merchant ID.
- **Session cookie:** Random 32-byte token stored in an **`HttpOnly; SameSite=Lax; Path=/`** cookie (`rayspay_demo_session`). **Only the SHA-256 hash** of the token is stored in dashboard memory. API keys, webhook secrets, and admin tokens remain strictly server-side.
  - Because localhost runs over plain `http://127.0.0.1`, the cookie does not set the `Secure` attribute. Do not deploy demo mode over public HTTP.
- **Per-visitor scoping:** Every `/api/payments*`, `/api/checkout/sessions`, and `/api/stream` request requires a valid unexpired session cookie (`401 DEMO_SESSION_REQUIRED`). All `rays-payments` calls use that visitor's own `apiKey`, and each session owns its own SSE stream pool, diff tracker, and balance cache.
- **Strict webhook filtering:** In demo mode, any webhook event missing `payload.merchantId` or carrying a different `merchantId` is dropped before reaching the visitor's stream.
- **Hosted checkout:** Clicking **Hosted checkout** calls `POST /api/checkout/sessions` with the visitor's own API key (validating amount, fee payer, and payment quota) and opens the sandbox checkout page (`http://127.0.0.1:3002/c/...`).

## Default Limits

| Setting | Default | Behavior |
| --- | --- | --- |
| `DEMO_SESSION_TTL_MS` | `1800000` (30 min) | Session expires automatically; cookie cleared |
| `DEMO_MAX_ACTIVE_SESSIONS` | `20` | New starts return `429 DEMO_SESSION_LIMIT_REACHED` |
| `DEMO_MAX_PAYMENTS_PER_SESSION` | `20` | Counts both `POST /api/payments` and `POST /api/checkout/sessions` (`429 DEMO_PAYMENT_LIMIT_REACHED`) |
| `DEMO_MAX_AMOUNT_RUPEES` | `1000` (₹1,000) | Higher amounts return `400 INVALID_REQUEST` |
| `DEMO_CREATE_SESSION_LIMIT_PER_IP` | `5` per `15 min` | `POST /api/demo/start` returns `429 RATE_LIMIT_EXCEEDED` |
| `DEMO_CLEANUP_INTERVAL_MS` | `15000` (15 s) | Sweeps expired sessions |

`infra/docker-compose.demo.yml` keeps `PAYMENTS_RATE_LIMIT_KEY_PER_MINUTE=60` (matching the default) while raising only `PAYMENTS_RATE_LIMIT_IP_PER_MINUTE=1200` for up to 20 concurrent visitors sharing the dashboard container's IP and polling every `5 s` (`12 req/min` per key).

## Expiry, Cleanup & Permanent Ledger Data

When a session expires (or the visitor clicks **End session**):
1. All SSE streams for that session are closed and its timers are stopped immediately.
2. The webhook endpoint is deleted via `DELETE /v1/webhook-endpoints/:id` using the merchant's API key.
3. The merchant is disabled via `POST /v1/admin/merchants/:id/disable`.
4. The per-merchant secret is removed from `merchant-receiver` via `DELETE /internal/merchants/:id/webhook-secret`.

With **Rays `v0.6.2`+**, disabling a demo merchant also blocks viewing and paying any unpaid open hosted checkout link (`404 NOT_FOUND`); already-submitted / already-authorized auto-capture payments continue to settle via `ledger_ops`.

On dashboard restart with `DEMO_MODE=true`, startup disables any active merchants whose name starts with `Rayspay Demo Session ` and removes their receiver secrets. (Their old API keys are not stored, so leftover webhook endpoints cannot be deleted on restart without an admin webhook-delete endpoint in `Rays`.)

> **Ledger entries are permanent.** `LedgerGuard` is an immutable double-entry ledger — disabling a demo merchant does **not** delete its historical journal entries.
