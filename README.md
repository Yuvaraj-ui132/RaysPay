# Rayspay

Rayspay is a test-mode (fake money) payment platform, modelled on Stripe, that combines three open-source parts: [Rays](https://github.com/Yuvaraj-ui132/Rays) (gateway + bank simulator), [LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard) (ledger) and [hookmend](https://github.com/Yuvaraj-ui132/hookmend) (webhooks), with a live dashboard.

> **TEST MODE ONLY — FAKE MONEY.** Never enter real card numbers or bank details. Rayspay is a learning and portfolio project, not a licensed payment service.

[![CI](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/ci.yml/badge.svg)](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/ci.yml)
[![Dashboard Service](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/dashboard.yml/badge.svg)](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/dashboard.yml)
[![Merchant Receiver](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/merchant-receiver.yml/badge.svg)](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/merchant-receiver.yml)
[![End-to-End Payment Flow](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/e2e.yml/badge.svg)](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/e2e.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

![Rayspay dashboard overview showing session metrics, LedgerGuard balances, recent payments, and webhooks](./docs/img/dashboard-overview.png)

## Parts of the platform

| Part | What it does | Stripe-world equivalent | Repo | Pinned version |
| --- | --- | --- | --- | --- |
| **Rays gateway** | `/v1` payments API, API keys, state machine, idempotency, outbox relay | PaymentIntents API | [Rays](https://github.com/Yuvaraj-ui132/Rays) | `rays-payments:v0.1.0` |
| **Rays simulator** | Fake bank that approves, declines, times out, or sends duplicate/out-of-order callbacks | Card network / issuing bank (test mode) | [Rays](https://github.com/Yuvaraj-ui132/Rays) | `rays-simulator:v0.1.0` |
| **LedgerGuard** | Balanced double-entry ledger, append-only entries, two-step reversals | Internal money ledger | [LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard) | `ledgerguard:v1.0.1` |
| **hookmend** | Receives outbox events, signs webhooks, deduplicates, retries failures | Webhook delivery system | [hookmend](https://github.com/Yuvaraj-ui132/hookmend) | `hookmend:v1.0.0` |
| **Dashboard** | Live browser UI (SSE) for payments, ledger balances, and verified webhooks | Stripe Dashboard (demo slice) | This repo (`services/dashboard`) | Built locally |
| **Merchant receiver** | Demo target server that verifies hookmend HMAC signatures in memory | Your app's webhook endpoint | This repo (`services/merchant-receiver`) | Built locally |

This repository does not contain the source code for Rays, LedgerGuard, or hookmend. All external images are pinned in one `x-images` block at the top of [infra/docker-compose.yml](./infra/docker-compose.yml) (no `latest` tags).

## What you can do

- Create a fake-money payment in `INR` via the API or the live dashboard.
- Pick a bank simulator scenario (`success`, `insufficient_funds`, `bank_timeout`, `late_callback`, `duplicate_callback`, `out_of_order`, or seeded `random`).
- Capture an authorized payment and watch balanced entries post to LedgerGuard.
- Refund a captured payment with a two-step reversal approved by a separate service identity.
- Watch webhook events arrive at the demo merchant receiver with verified HMAC signatures (with `OUTBOX_RELAY_ENABLED=true`).

## Architecture

```mermaid
flowchart LR
  subgraph Rayspay["Rayspay (this repo)"]
    Browser["Browser (127.0.0.1:3001)"] --> Dashboard["dashboard"]
    Receiver["merchant-receiver"]
  end

  subgraph Rays["Rays (v0.1.0 images)"]
    Payments["rays-payments"]
    Simulator["rays-simulator"]
  end

  subgraph LedgerRepo["LedgerGuard (v1.0.1 image)"]
    Ledger["ledgerguard"]
  end

  subgraph HookmendRepo["hookmend (v1.0.0 image)"]
    Hookmend["hookmend"]
    Mongo[("MongoDB 7 (rs0)")]
    Redis[("Redis 7")]
  end

  PG[("PostgreSQL 16 (pgvector)")]

  Dashboard -->|"REST + SSE poll"| Payments
  Dashboard -->|"read balances"| Ledger
  Dashboard -->|"read /events"| Receiver
  Payments --> PG
  Payments -->|"HMAC POST /v1/authorize"| Simulator
  Simulator -->|"HMAC callback"| Payments
  Payments -->|"HS256 JWT REST"| Ledger
  Ledger --> PG
  Payments -->|"OutboxRelay + HMAC"| Hookmend
  Hookmend --> Mongo
  Hookmend --> Redis
  Hookmend -->|"signed webhook"| Receiver
```

## Money example

Capturing **Rs 100.00** (`10000` paise) takes a **2%** fee (`200` paise, rounded half up in integers) and credits **Rs 98.00** (`9800` paise) to the merchant:

| Step | Clearing (`ASSET`) | Merchant payable (`LIABILITY`) | Platform fees (`REVENUE`) |
| --- | --- | --- | --- |
| After capture (`Rs 100.00`) | `Rs 100.00` | `Rs 98.00` | `Rs 2.00` |
| After full refund (`Rs 100.00`) | `Rs 0.00` | `Rs 0.00` | `Rs 0.00` |

## Quick start

**Prerequisites:** Docker Desktop (allocate about **1.5 GB+ extra RAM** for MongoDB, Redis, `hookmend`, `ledgerguard`, `rays-payments`, `rays-simulator`, `merchant-receiver`, and `dashboard`) and Node.js 20+.

1. Generate local dev secrets into a git-ignored `.env`:
   - **PowerShell (Windows):** `powershell -ExecutionPolicy Bypass -File scripts/gen-dev-secrets.ps1`
   - **Bash (Linux/macOS):** `bash scripts/gen-dev-secrets.sh`
2. Start the stack (pulls pinned images for Rays, LedgerGuard, and hookmend; builds dashboard and receiver):
   ```bash
   docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
   ```
3. Run the end-to-end demo script:
   ```bash
   node scripts/demo.mjs
   ```

Open the live dashboard at **`http://127.0.0.1:3001`** (API: `http://127.0.0.1:8080`, LedgerGuard: `http://127.0.0.1:8081`).

Stop and delete all local containers and volumes:

```bash
docker compose --env-file .env -f infra/docker-compose.yml down -v
```

To bump a pinned image version, edit the tag in the `x-images` block at the top of [infra/docker-compose.yml](./infra/docker-compose.yml), update the table above, run `docker compose --env-file .env -f infra/docker-compose.yml up -d --wait`, and verify with `node scripts/e2e-payment-flow.mjs` and `node scripts/demo.mjs`.

## Screens

![Payments list showing filter chips, status badges, copyable IDs, scenarios, and Capture/Refund actions](./docs/img/payments-list.png)
*Payments list: filter by status, copy payment IDs, and run Capture or Refund.*

![Webhooks feed showing live event types and Signature verified badges](./docs/img/webhooks-feed.png)
*Webhooks feed: live events delivered via `hookmend` with verified HMAC signatures.*

## Limits (on purpose)

- **Fake money only:** No real cards, banks, UPI, or payouts. `ALLOW_PRIVATE_DOWNSTREAM=true` and `PAYMENTS_ALLOW_INSECURE_WEBHOOKS=true` are enabled for the local demo stack only.
- **Shared webhook signing secret:** `hookmend v1.0.0` uses one global `OUTGOING_SIGNING_SECRET` across merchants.
- **DB locks held during HTTP calls:** Inside `rays-payments`, LedgerGuard capture/refund calls and outbox relay HTTP calls hold database locks and pooled connections during outbound calls (pool default `16`).
- **Sandbox reversal approver:** Automatic approval by `rayspay-sandbox-approver` satisfies LedgerGuard's distinct-identity check for test mode only; it is not real four-eyes control.
- **Dashboard polls once a second:** The dashboard server polls `payments`, `LedgerGuard`, and `merchant-receiver` roughly every second while a browser is connected, and caps concurrent SSE streams at `20`.
- **In-memory simulator callbacks:** Pending callbacks live in memory and are lost if `rays-simulator` restarts.
- **Single demo merchant:** The dashboard creates one demo merchant on startup and computes KPIs from its last `100` payments.

## Docs

**Platform docs (this repo):**
- [docs/DESIGN.md](./docs/DESIGN.md) — platform design, repo boundaries, money rules, and security model
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — components, pinned images, diagram, and payment states
- [docs/WEBHOOKS.md](./docs/WEBHOOKS.md) — webhook wiring, signature verification (Node + Java), and retries
- [docs/DASHBOARD.md](./docs/DASHBOARD.md) — live dashboard features, strict CSP, and limits
- [docs/LOCAL-DEV.md](./docs/LOCAL-DEV.md) — local setup, bumping pinned image tags, and teardown

**Gateway docs (moved to [Rays](https://github.com/Yuvaraj-ui132/Rays)):**
- [API reference](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/API.md) ([pointer](./docs/API.md))
- [Payments service](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/PAYMENTS-SERVICE.md) ([pointer](./docs/PAYMENTS-SERVICE.md))
- [Payment simulator](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/SIMULATOR.md) ([pointer](./docs/SIMULATOR.md))
- [LedgerGuard contract](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/LEDGER-CONTRACT.md) ([pointer](./docs/LEDGER-CONTRACT.md))

## Tests and CI

Verified CI test counts for this repository (updated from the PR CI run):

- **Dashboard** (`services/dashboard`, Vitest): `16` passed (`8` server, `8` client)
- **Merchant Receiver** (`services/merchant-receiver`, Vitest): `4` passed

Tests for `rays-payments`, `rays-simulator`, and the LedgerGuard contract smoke test run in [Yuvaraj-ui132/Rays](https://github.com/Yuvaraj-ui132/Rays).

GitHub Actions workflows in this repo:

- `CI` (`ci.yml`) — tracked `.env` and secret-pattern checks (`Repo Hygiene`)
- `Dashboard Service` (`dashboard.yml`) — tests, Vite build, and production dependency audit (`Dashboard Tests`)
- `Merchant Receiver` (`merchant-receiver.yml`) — unit tests and production dependency audit (`Merchant Receiver Tests`)
- `End-to-End Payment Flow` (`e2e.yml`) — full stack against pinned images, downtime retries, dashboard SSE check, and `scripts/demo.mjs` (`End-to-End Payment Flow`)
- `CodeQL` (`codeql.yml`) — static analysis for JavaScript/TypeScript (`Analyze (javascript-typescript)`)

## Security, contributing, and license

- **Security:** Report vulnerabilities via GitHub Private Vulnerability Reporting — see [SECURITY.md](./SECURITY.md).
- **Contributing:** See [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md).
- **License:** [MIT License](./LICENSE).
