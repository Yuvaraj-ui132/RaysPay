# Rayspay

A test-mode payment simulator (fake money) that connects my [LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard) ledger and my [hookmend](https://github.com/Yuvaraj-ui132/hookmend) webhook gateway through a new payments service, with a live dashboard.

> **TEST MODE ONLY — FAKE MONEY.** Never enter real card numbers or bank details. Rayspay is a learning and portfolio project, not a licensed payment company.

[![CI](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/ci.yml/badge.svg)](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/ci.yml)
[![Payments Service](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/payments.yml/badge.svg)](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/payments.yml)
[![End-to-End Payment Flow](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/e2e.yml/badge.svg)](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/e2e.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

![Rayspay dashboard overview showing session metrics, LedgerGuard balances, recent payments, and webhooks](./docs/img/dashboard-overview.png)

## What you can do

- Create a fake-money payment in INR via the API or the live dashboard.
- Pick a bank simulator scenario (`success`, `insufficient_funds`, `bank_timeout`, `late_callback`, `duplicate_callback`, `out_of_order`, or seeded `random`).
- Capture an authorized payment and watch balanced entries post to LedgerGuard.
- Refund a captured payment with a two-step reversal approved by a separate service identity.
- Watch webhook events arrive at the demo merchant receiver with verified HMAC signatures.

## How a payment flows

### Architecture

```mermaid
flowchart LR
  Browser["Browser (127.0.0.1:3001)"] --> Dashboard["dashboard (Node 20 + React/Vite)"]
  Dashboard -->|"REST + SSE poll"| Payments["payments (Java 21 + Spring Boot)"]
  Dashboard -->|"read balances"| Ledger["LedgerGuard v1.0.1"]
  Dashboard -->|"read /events"| Receiver["merchant-receiver (Node 20)"]
  Payments --> PG[("PostgreSQL 16 (pgvector)")]
  Payments -->|"HMAC POST /v1/authorize"| Simulator["simulator (Node 20 + Express 5)"]
  Simulator -->|"HMAC callback"| Payments
  Payments -->|"HS256 JWT REST"| Ledger
  Ledger --> PG
  Payments -->|"OutboxRelay + HMAC"| Hookmend["hookmend v1.0.0"]
  Hookmend --> Mongo[("MongoDB 7 (rs0)")]
  Hookmend --> Redis[("Redis 7")]
  Hookmend -->|"signed webhook"| Receiver
```

### Payment state machine

```mermaid
stateDiagram-v2
  [*] --> created
  created --> authorized: simulator authorization_succeeded
  created --> failed: simulator authorization_failed
  authorized --> captured: capture (LedgerGuard 3-leg journal)
  authorized --> failed: authorization failure
  captured --> refunded: full refund (LedgerGuard reversal)
  failed --> [*]
  refunded --> [*]
```

`failed` and `refunded` are terminal. Every transition writes an append-only row in `payment_events` in the same transaction, and a PostgreSQL trigger enforces the same rules.

## Money example

Capturing **Rs 100.00** (`10000` paise) takes a **2%** fee (`200` paise, rounded half up in integers) and credits **Rs 98.00** (`9800` paise) to the merchant:

| Step | Clearing (`ASSET`) | Merchant payable (`LIABILITY`) | Platform fees (`REVENUE`) |
| --- | --- | --- | --- |
| After capture (`Rs 100.00`) | `Rs 100.00` | `Rs 98.00` | `Rs 2.00` |
| After full refund (`Rs 100.00`) | `Rs 0.00` | `Rs 0.00` | `Rs 0.00` |

## Quick start

**Prerequisites:** Docker Desktop (allocate about **1.5 GB+ extra RAM** for MongoDB, Redis, `hookmend`, and the receiver) and Node.js 20+.

1. Generate local dev secrets into a git-ignored `.env`:
   - **PowerShell (Windows):** `powershell -ExecutionPolicy Bypass -File scripts/gen-dev-secrets.ps1`
   - **Bash (Linux/macOS):** `bash scripts/gen-dev-secrets.sh`
2. Start the stack:
   ```bash
   docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
   ```
3. Run the end-to-end demo script:
   ```bash
   node scripts/demo.mjs
   ```

Open the live dashboard at **`http://127.0.0.1:3001`** (API: `http://127.0.0.1:8080`, LedgerGuard: `http://127.0.0.1:8081`).

Shortened sample output from a real CI run (`node scripts/demo.mjs`):

```text
Rayspay demo (TEST MODE ONLY, fake money) — scenario: success
2. Created payment ... for Rs 100.00 (status: created)
4. Simulator callback arrived — payment is now "authorized"
5. Captured Rs 100.00 (fee: Rs 2.00, net to merchant: Rs 98.00)
6. Ledger after capture: clearing Rs 100.00, merchant Rs 98.00, platform fees Rs 2.00
7. Refunded Rs 100.00 (status: refunded)
8. Ledger after refund: clearing Rs 0.00, merchant Rs 0.00, platform fees Rs 0.00
9. Webhooks delivered to merchant-receiver: payment.created, payment.authorized, payment.captured, payment.refunded (signatures verified: YES)
Demo complete!
```

Stop and delete all local containers and volumes:

```bash
docker compose --env-file .env -f infra/docker-compose.yml down -v
```

## What is interesting in here

- **Money as integer paise:** Amounts are stored as `BIGINT` paise (`INR` only in v1) with no floats; the 2% fee uses integer arithmetic in [FeeCalculator.java](./services/payments/src/main/java/com/rayspay/payments/ledger/FeeCalculator.java) and database `CHECK` constraints in [V1__init_payments_schema.sql](./services/payments/src/main/resources/db/migration/V1__init_payments_schema.sql).
- **Idempotency keys:** `POST /v1/payments`, `/capture`, and `/refunds` reserve `(merchant_id, key)` via a unique constraint in [IdempotencyHelper.java](./services/payments/src/main/java/com/rayspay/payments/api/IdempotencyHelper.java), replay stored responses on retry, reject changed bodies with `422`, and expire keys after 24 hours (see [docs/API.md](./docs/API.md)).
- **Transactional outbox with `SKIP LOCKED`:** State changes and outbox rows commit together; [OutboxRelay.java](./services/payments/src/main/java/com/rayspay/payments/webhook/OutboxRelay.java) claims pending rows with `FOR UPDATE SKIP LOCKED`, retries with backoff up to 10 attempts, and relies on `hookmend` deduplication for at-least-once delivery (see [docs/WEBHOOKS.md](./docs/WEBHOOKS.md)).
- **HMAC-signed callbacks and webhooks:** Both simulator callbacks and `hookmend` webhooks sign `<timestamp>.<id>.<rawBody>` with HMAC-SHA256, verify over raw bytes in constant time, and enforce a 5-minute timestamp window (see [docs/SIMULATOR.md](./docs/SIMULATOR.md) and [docs/WEBHOOKS.md](./docs/WEBHOOKS.md)).
- **Two-identity refund approval:** LedgerGuard requires a different identity to approve a reversal than the creator and requester. [LedgerJwtSigner.java](./services/payments/src/main/java/com/rayspay/payments/ledger/LedgerJwtSigner.java) mints 60-second HS256 JWTs for `rayspay-payments` and `rayspay-sandbox-approver`. Automatic sandbox approval is a documented simplification, not real four-eyes control (see [docs/LEDGER-CONTRACT.md](./docs/LEDGER-CONTRACT.md)).
- **Pinned CI, CodeQL, and Dependabot:** Workflows in [.github/workflows/](./.github/workflows/) use read-only top-level permissions and commit-SHA-pinned actions, paired with CodeQL analysis and monthly grouped updates in [.github/dependabot.yml](./.github/dependabot.yml).

## Screens

![Payments list showing filter chips, status badges, copyable IDs, scenarios, and Capture/Refund actions](./docs/img/payments-list.png)
*Payments list: filter by status, copy payment IDs, and run Capture or Refund.*

![Webhooks feed showing live event types and Signature verified badges](./docs/img/webhooks-feed.png)
*Webhooks feed: live events delivered via `hookmend` with verified HMAC signatures.*

## Limits (on purpose)

- **Fake money only:** No real cards, banks, UPI, or payouts. A best-effort Luhn check rejects card-like strings, and `ALLOW_PRIVATE_DOWNSTREAM=true` / `PAYMENTS_ALLOW_INSECURE_WEBHOOKS=true` are enabled for the local demo stack only.
- **Shared webhook signing secret:** `hookmend v1.0.0` uses one global `OUTGOING_SIGNING_SECRET` across merchants (per-merchant secrets need a future `hookmend` feature).
- **DB locks held during HTTP calls:** Both [OutboxRelay.java](./services/payments/src/main/java/com/rayspay/payments/webhook/OutboxRelay.java) and LedgerGuard capture/refund calls hold database locks and pooled connections during outbound HTTP calls (acceptable at demo scale; pool default is `16`).
- **Dashboard polls once a second:** The dashboard server polls `payments`, `LedgerGuard`, and `merchant-receiver` roughly every second while a browser is connected, and caps concurrent SSE streams at `20`.
- **In-memory simulator callbacks:** Pending callbacks live in memory and are lost if the simulator restarts.
- **Single demo merchant:** The dashboard creates one demo merchant on startup and computes KPIs from its last `100` payments.

## Built on

- [LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard) — run unchanged from `ghcr.io/yuvaraj-ui132/ledgerguard:v1.0.1`
- [hookmend](https://github.com/Yuvaraj-ui132/hookmend) — run unchanged from `ghcr.io/yuvaraj-ui132/hookmend:v1.0.0`

## Docs

- [docs/DESIGN.md](./docs/DESIGN.md) — system design, money rules, and security model
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — components and payment state machine
- [docs/API.md](./docs/API.md) — HTTP endpoints, error codes, idempotency, and manual `curl` walkthrough
- [docs/PAYMENTS-SERVICE.md](./docs/PAYMENTS-SERVICE.md) — schema, API keys, rate limits, and runtime limits
- [docs/LEDGER-CONTRACT.md](./docs/LEDGER-CONTRACT.md) — exact LedgerGuard `v1.0.1` REST calls and retry behavior
- [docs/SIMULATOR.md](./docs/SIMULATOR.md) — scenarios, delays, signing, and limits
- [docs/WEBHOOKS.md](./docs/WEBHOOKS.md) — registration, signature verification (Node + Java), and retries
- [docs/DASHBOARD.md](./docs/DASHBOARD.md) — live dashboard features, strict CSP, and limits
- [docs/LOCAL-DEV.md](./docs/LOCAL-DEV.md) — local setup, smoke test, and teardown

## Tests and CI

Latest verified CI test counts:

- **Payments Service** (`services/payments`, Maven + Testcontainers): `116` passed
- **Dashboard** (`services/dashboard`, Vitest): `16` passed (`8` server, `8` client)
- **Simulator** (`services/simulator`, Vitest): `13` passed
- **Merchant Receiver** (`services/merchant-receiver`, Vitest): `4` passed

GitHub Actions workflows:

- `CI` (`ci.yml`) — tracked `.env` and secret-pattern checks
- `Payments Service` (`payments.yml`) — Maven build and Testcontainers tests
- `Dashboard Service` (`dashboard.yml`) — tests, Vite build, and production dependency audit
- `Simulator Service` (`simulator.yml`) — unit tests and production dependency audit
- `Merchant Receiver` (`merchant-receiver.yml`) — unit tests and production dependency audit
- `Ledger Smoke Test` (`ledger-smoke.yml`) — LedgerGuard `v1.0.1` contract check in Compose
- `End-to-End Payment Flow` (`e2e.yml`) — full stack scenarios, downtime retries, dashboard SSE check, and `scripts/demo.mjs`
- `CodeQL` (`codeql.yml`) — static analysis for Java/Kotlin and JavaScript/TypeScript

## Security, contributing, and license

- **Security:** Report vulnerabilities via GitHub Private Vulnerability Reporting — see [SECURITY.md](./SECURITY.md).
- **Contributing:** See [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md).
- **License:** [MIT License](./LICENSE).
