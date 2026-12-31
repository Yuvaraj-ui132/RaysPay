# Rayspay Platform Design

Rayspay is a **test-mode-only** payment platform with **fake money**. It combines three separate repositories through Docker Compose, paired with a demo merchant receiver and a live dashboard:

- **[Rays](https://github.com/Yuvaraj-ui132/Rays)** — payments gateway (`rays-payments:v0.6.2`), fake bank simulator (`rays-simulator:v0.6.2`), and hosted checkout (`rays-checkout:v0.6.2`).
- **[LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard)** — double-entry ledger (`ledgerguard:v1.0.2`).
- **[hookmend](https://github.com/Yuvaraj-ui132/hookmend)** — webhook delivery gateway (`hookmend:v2.1.2`).

It never handles real card numbers or bank details.

## 1. Goals and non-goals

Goals
- Combine Rays, LedgerGuard, and hookmend into one runnable end-to-end payment platform.
- Keep money records consistent: integer paise only, balanced double-entry journals, idempotency keys on writes, and a transactional outbox feeding hookmend.
- Verify the full integrated path (payments → simulator → ledger → outbox → hookmend → receiver → dashboard) in CI against pinned published images.

Non-goals
- Real money, real cards, real bank or UPI integrations.
- End-user login, multi-tenant merchant switcher, multiple currencies, partial refunds, tax, payouts, or Kafka.
- Hosting gateway, ledger, or webhook source code in this repository.

## 2. How the parts fit together

| Part | Repo | Pinned version | Role |
| --- | --- | --- | --- |
| Payments gateway | [Rays](https://github.com/Yuvaraj-ui132/Rays) | `rays-payments:v0.6.2` | `/v1` API, API keys, state machine, idempotency, fees, admin/audit APIs, LedgerGuard client, lease-based outbox relay (`OUTBOX_RELAY_ENABLED=true`) & `ledger_ops` (`V9`/`V10`). |
| Bank simulator | [Rays](https://github.com/Yuvaraj-ui132/Rays) | `rays-simulator:v0.6.2` | Runs test scenarios and sends HMAC-signed authorization callbacks to `payments`. |
| Hosted checkout | [Rays](https://github.com/Yuvaraj-ui132/Rays) | `rays-checkout:v0.6.2` | Customer-facing sandbox checkout page (`127.0.0.1:3002`), talking to `payments` via `CHECKOUT_INTERNAL_SECRET` HMAC. |
| Ledger | [LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard) | `ledgerguard:v1.0.2` | Balanced double-entry journals, append-only entries, two-step reversals. |
| Webhook gateway | [hookmend](https://github.com/Yuvaraj-ui132/hookmend) | `hookmend:v2.1.2` | Ingests outbox events, validates per-merchant Draft-07 schemas, deduplicates, signs, and delivers webhooks with retries. |
| Merchant receiver | This repo | `services/merchant-receiver` | Demo target endpoint that verifies hookmend HMAC signatures and holds recent events in memory. |
| Live dashboard | This repo | `services/dashboard` | Express 5 BFF + React/Vite UI polling services every ~1 s over SSE while a browser is connected. |

Detailed service contracts live in the upstream repos:
- [Rays API reference](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/API.md)
- [Rays payments service notes](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/PAYMENTS-SERVICE.md)
- [Rays simulator scenarios & signing](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/SIMULATOR.md)
- [LedgerGuard REST contract](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/LEDGER-CONTRACT.md)

## 3. Money rules

- Amounts are integers in paise (`BIGINT`), `INR` only. No floating-point numbers.
- Capture posts one 3-leg `PAYMENT` journal to LedgerGuard: `DEBIT` `RAYSPAY-CLEARING` (gross), `CREDIT` `RAYSPAY-MERCHANT-<merchantId>` (net), `CREDIT` `RAYSPAY-FEES` (2% fee, rounded half up in integers; omitted if `0`).
- Refund reverses the capture journal using LedgerGuard's two-step reversal flow (`rayspay-payments` requests, `rayspay-sandbox-approver` approves in test mode). Automatic approval is a sandbox simplification, not real four-eyes control.
- Database triggers and constraints enforce balanced entries and allowed state transitions.

## 4. Event and webhook flow

1. In `rays-payments`, every state change commits its `outbox_events` row in the same PostgreSQL transaction.
2. In this platform stack, `infra/docker-compose.yml` sets `OUTBOX_RELAY_ENABLED=true`. `OutboxRelay` claims `PENDING` rows with a lease (`FOR UPDATE SKIP LOCKED`, `locked_by` / `locked_until`), sends HMAC-signed requests to `hookmend` (`POST /ingest/m-<merchantId>`) outside any DB transaction, and records results with lease fencing.
3. `hookmend` verifies the ingest signature, deduplicates by `eventId`, signs the outgoing payload with the merchant's AES-256-GCM encrypted outgoing secret (keyed by `OUTGOING_SECRETS_KEY`), and delivers to `http://merchant-receiver:4001/webhooks` with retries and backoff.
4. `services/merchant-receiver` verifies signatures over raw bytes before parsing and stores recent events in memory.
5. `services/dashboard` reads payments, ledger balances, and receiver events to update the browser via SSE.

See [docs/WEBHOOKS.md](./WEBHOOKS.md) and [docs/DASHBOARD.md](./DASHBOARD.md).

## 5. Security rules (platform view)

- All external container images are pinned to exact release tags in `x-images` in [infra/docker-compose.yml](../infra/docker-compose.yml) (no `latest` tags).
- `ALLOW_PRIVATE_DOWNSTREAM=true` (on `hookmend`) and `PAYMENTS_ALLOW_INSECURE_WEBHOOKS=true` (on `payments`) are set **only** for this local isolated Compose demo so webhooks can reach `http://merchant-receiver:4001`.
- The dashboard enforces a strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'`) and keeps the demo merchant API key strictly on the server.
- Secrets come from `.env` (git-ignored, generated locally by `scripts/gen-dev-secrets.{sh,ps1}`, >= 32 random bytes per secret — `Rays v0.3.3` rejects blanks, values `< 32` bytes, `change-me`, `replace_with_*`, and `example`/`placeholder`).
- CI runs `Repo Hygiene`, `Dashboard Tests`, `Merchant Receiver Tests`, `End-to-End Payment Flow`, and `CodeQL` (`javascript-typescript`) with pinned action SHAs and read-only default permissions.

## 6. Verification

- `scripts/e2e-payment-flow.mjs` tests the full integrated stack against the pulled images: merchant bootstrap, webhook endpoint registration, `success` → capture → ledger balances → refund → zero, all failure/edge scenarios (`insufficient_funds`, `bank_timeout`, `late_callback`, `duplicate_callback`, `out_of_order`, seeded `random`), receiver downtime retry, hookmend downtime outbox hold/recovery, and dashboard `/health` + live SSE `payment_status`.
- `scripts/demo.mjs` walks through a single payment from creation to verified webhook delivery (steps 1–9).
- Component-level tests for `payments`, `simulator`, and the LedgerGuard contract smoke test run in [Yuvaraj-ui132/Rays](https://github.com/Yuvaraj-ui132/Rays).
