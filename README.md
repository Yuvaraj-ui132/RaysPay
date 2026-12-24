<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/rayspay-logo-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/rayspay-logo-light.png">
  <img alt="Rayspay" src="./docs/assets/rayspay-logo-light.png" width="280">
</picture>

<br>

Rayspay is a test-mode (fake money) payment platform, modelled on Stripe, that combines **Rays** (gateway + bank simulator), **LedgerGuard** (ledger) and **hookmend** (webhooks), with a live dashboard.

[![CI](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/ci.yml/badge.svg)](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/ci.yml) [![Dashboard Service](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/dashboard.yml/badge.svg)](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/dashboard.yml) [![Merchant Receiver](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/merchant-receiver.yml/badge.svg)](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/merchant-receiver.yml) [![End-to-End Payment Flow](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/e2e.yml/badge.svg)](https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/e2e.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-0b1220.svg?style=flat-square)](./LICENSE)

</div>

> **TEST MODE ONLY — FAKE MONEY.** Never enter real card numbers or bank details. Rayspay is a learning and portfolio project, not a licensed payment service.

<div align="center"><img src="docs/img/dashboard-overview.png" width="900" alt="Rayspay live dashboard showing session metrics, LedgerGuard balances, recent payments, and verified webhooks"></div>

## At a glance

<div align="center">

| 4 | 16 | 4 | 12 |
|:---:|:---:|:---:|:---:|
| **Pinned service images**<br>Rays gateway, Rays simulator, LedgerGuard, hookmend | **Dashboard tests**<br>passing in CI (`8` server, `8` client) | **Receiver tests**<br>passing in CI | **End-to-end checks**<br>passing in CI |

<sub>Counts come from the latest CI runs on `main` (`5d14b4d`). Gateway and ledger unit tests run in their own repositories.</sub>

</div>

## How it works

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

1. Create a fake-money payment in `INR` paise via the API or the dashboard, with an idempotency key.
2. Confirm the payment and pick a bank scenario (`success`, `insufficient_funds`, `bank_timeout`, `late_callback`, `duplicate_callback`, `out_of_order`, or seeded `random`).
3. The simulator sends an HMAC-signed callback back to the payments gateway, moving the payment to `authorized` or `failed`.
4. Capture posts one balanced 3-leg journal to **LedgerGuard**; a full refund posts a two-step reversal approved by a second service identity.
5. Every state change commits an outbox row; with `OUTBOX_RELAY_ENABLED=true`, **hookmend** signs and delivers webhooks to the demo receiver.

Capturing **Rs 100.00** (`10000` paise) takes a **2%** fee (`200` paise, rounded half up in integers) and credits **Rs 98.00** (`9800` paise) to the merchant:

| Step | Clearing (`ASSET`) | Merchant payable (`LIABILITY`) | Platform fees (`REVENUE`) |
|:---|:---:|:---:|:---:|
| After capture (`Rs 100.00`) | `Rs 100.00` | `Rs 98.00` | `Rs 2.00` |
| After full refund (`Rs 100.00`) | `Rs 0.00` | `Rs 0.00` | `Rs 0.00` |

## Parts of the platform

<table>
<tr><td width="50%" valign="top">

**Rays gateway** · `rays-payments:v0.1.0`
*Stripe-world equivalent: PaymentIntents API*
- Exposes `/v1` endpoints, API keys, idempotency, and the payment state machine.
- Calls **LedgerGuard** and relays outbox events (`OUTBOX_RELAY_ENABLED=true`).

[![Code](https://img.shields.io/badge/Code-0b1220?style=flat-square&logo=github&logoColor=white)](https://github.com/Yuvaraj-ui132/Rays) [![API_docs](https://img.shields.io/badge/API_docs-0f5f6b?style=flat-square)](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/API.md)
</td><td width="50%" valign="top">

**Rays simulator** · `rays-simulator:v0.1.0`
*Stripe-world equivalent: test-mode card network / issuing bank*
- Runs configurable success, decline, timeout, late, duplicate, and out-of-order scenarios.
- Sends HMAC-signed callbacks to **Rays gateway** (internal Docker port only).

[![Code](https://img.shields.io/badge/Code-0b1220?style=flat-square&logo=github&logoColor=white)](https://github.com/Yuvaraj-ui132/Rays) [![Docs](https://img.shields.io/badge/Docs-0f5f6b?style=flat-square)](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/SIMULATOR.md)
</td></tr>
<tr><td width="50%" valign="top">

**LedgerGuard** · `ledgerguard:v1.0.1`
*Stripe-world equivalent: internal double-entry money ledger*
- Stores balanced, append-only integer paise entries enforced by PostgreSQL triggers.
- Requires a separate identity to approve reversals and adjustments.

[![Code](https://img.shields.io/badge/Code-0b1220?style=flat-square&logo=github&logoColor=white)](https://github.com/Yuvaraj-ui132/Ledgerguard) [![Contract](https://img.shields.io/badge/Contract-0f5f6b?style=flat-square)](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/LEDGER-CONTRACT.md)
</td><td width="50%" valign="top">

**hookmend** · `hookmend:v1.0.0`
*Stripe-world equivalent: webhook delivery system*
- Verifies ingest signatures, deduplicates events, and retries failed deliveries with backoff.
- Uses MongoDB 7 (`rs0`) and Redis 7 (internal Docker network only).

[![Code](https://img.shields.io/badge/Code-0b1220?style=flat-square&logo=github&logoColor=white)](https://github.com/Yuvaraj-ui132/hookmend) [![Webhooks](https://img.shields.io/badge/Webhooks-0f5f6b?style=flat-square)](./docs/WEBHOOKS.md)
</td></tr>
<tr><td width="50%" valign="top">

**Dashboard** · `services/dashboard` (built locally)
*Stripe-world equivalent: Stripe Dashboard (demo slice)*
- Live browser UI over Server-Sent Events for payments, balances, and verified webhooks.
- Keeps the demo merchant API key strictly on the server with a strict CSP.

[![Code](https://img.shields.io/badge/Code-0b1220?style=flat-square&logo=github&logoColor=white)](./services/dashboard) [![Docs](https://img.shields.io/badge/Docs-0f5f6b?style=flat-square)](./docs/DASHBOARD.md)
</td><td width="50%" valign="top">

**Merchant receiver** · `services/merchant-receiver` (built locally)
*Stripe-world equivalent: your app's webhook endpoint*
- Verifies outgoing **hookmend** HMAC signatures over raw request bytes.
- Stores recent events in memory for the dashboard and demo script.

[![Code](https://img.shields.io/badge/Code-0b1220?style=flat-square&logo=github&logoColor=white)](./services/merchant-receiver)
</td></tr>
</table>

External image tags live together in the `x-images` block at the top of `infra/docker-compose.yml` (no `latest` tags).

## Screens

<table><tr>
<td width="50%" align="center" valign="top"><img src="docs/img/payments-list.png" alt="Payments list with status filter chips, copyable IDs, scenarios, and Capture/Refund actions"><br><sub>Payments list: filter by status, copy payment IDs, and run Capture or Refund.</sub></td>
<td width="50%" align="center" valign="top"><img src="docs/img/webhooks-feed.png" alt="Webhooks feed showing live event types and Signature verified badges"><br><sub>Webhooks feed: live events delivered via hookmend with verified HMAC signatures.</sub></td>
</tr></table>

## Quick start

Requires Docker Desktop (about **1.5 GB+ extra RAM** for MongoDB, Redis, **hookmend**, **LedgerGuard**, and **Rays**) and Node.js 20+.

1. Generate local dev secrets into a git-ignored `.env`:
   - **PowerShell:** `powershell -ExecutionPolicy Bypass -File scripts/gen-dev-secrets.ps1`
   - **Bash:** `bash scripts/gen-dev-secrets.sh`
2. Start the stack (pulls pinned images; builds dashboard and receiver):
   `docker compose --env-file .env -f infra/docker-compose.yml up -d --wait`
3. Run the demo script:
   `node scripts/demo.mjs` (open the dashboard at `http://127.0.0.1:3001`, API at `http://127.0.0.1:8080`, ledger at `http://127.0.0.1:8081`).

<details>
<summary>Sample output from `node scripts/demo.mjs`</summary>

```text
Rayspay demo (TEST MODE ONLY, fake money) — scenario: success
1. Created test merchant 65a7f67b-f95b-4678-8784-1aeca7947586 (key prefix: rk_test_urxz...)
   Registered demo webhook endpoint (hookmend source: m-65a7f67b-f95b-4678-8784-1aeca7947586)
2. Created payment 79ededd0-5036-449d-a38a-be7a442433cc for Rs 100.00 (status: created)
3. Requested authorization from simulator (scenario: success)
4. Simulator callback arrived — payment is now "authorized"
5. Captured Rs 100.00 (fee: Rs 2.00, net to merchant: Rs 98.00)
6. Ledger after capture: clearing Rs 100.00, merchant Rs 98.00, platform fees Rs 2.00
7. Refunded Rs 100.00 (status: refunded)
8. Ledger after refund: clearing Rs 0.00, merchant Rs 0.00, platform fees Rs 0.00
9. Webhooks delivered to merchant-receiver: payment.created, payment.authorized, payment.captured, payment.refunded (signatures verified: YES)
Demo complete!
```

</details>

<details>
<summary>Teardown and bumping pinned image tags</summary>

Stop and remove all containers and volumes:

```bash
docker compose --env-file .env -f infra/docker-compose.yml down -v
```

To bump a pinned image version, update its tag in `x-images` in `infra/docker-compose.yml`, update the matching card above, restart with `up -d --wait`, and verify with `node scripts/e2e-payment-flow.mjs` and `node scripts/demo.mjs`.

</details>

## Limits (on purpose)

- **Fake money only:** No real cards, banks, UPI, or payouts. `ALLOW_PRIVATE_DOWNSTREAM=true` and `PAYMENTS_ALLOW_INSECURE_WEBHOOKS=true` are enabled for the local demo stack only.
- **Shared webhook signing secret:** `hookmend v1.0.0` uses one global `OUTGOING_SIGNING_SECRET` across merchants.
- **DB locks held during HTTP calls:** Inside `rays-payments`, LedgerGuard capture/refund calls and outbox relay HTTP calls hold database locks and pooled connections during outbound calls (pool default `16`).
- **Sandbox reversal approver:** Automatic approval by `rayspay-sandbox-approver` satisfies LedgerGuard's distinct-identity check for test mode only; it is not real four-eyes control.
- **Dashboard polls once a second:** Polls `payments`, `LedgerGuard`, and `merchant-receiver` roughly every second while a browser is connected; caps concurrent SSE streams at `20`.
- **In-memory simulator callbacks:** Pending callbacks live in memory and are lost if `rays-simulator` restarts.
- **Single demo merchant:** The dashboard creates one demo merchant on startup and computes KPIs from its last `100` payments.

## Roadmap (planned, not done)

- **Hosted checkout** — planned fake-money checkout page driving the existing payment flow.
- **Per-merchant webhook secrets** — planned once **hookmend** supports per-source signing secrets.
- **Multi-merchant and fee options** — planned support for multiple test merchants and configurable fee rates.
- **Admin panel with audit log** — planned operator view over events, reversals, and webhook deliveries.
- **Contributor-ready docs** — planned clearer walkthroughs for running and testing each repo together.

<div align="center">

[![Docs](https://img.shields.io/badge/Docs-0f5f6b?style=flat-square)](./docs/README.md) [![Design](https://img.shields.io/badge/Design-0f5f6b?style=flat-square)](./docs/DESIGN.md) [![Local_dev](https://img.shields.io/badge/Local_dev-0f5f6b?style=flat-square)](./docs/LOCAL-DEV.md) [![Security](https://img.shields.io/badge/Security-0b1220?style=flat-square)](./SECURITY.md) [![Contributing](https://img.shields.io/badge/Contributing-0b1220?style=flat-square)](./CONTRIBUTING.md) [![License](https://img.shields.io/badge/License-MIT-0b1220?style=flat-square)](./LICENSE)

Built on **Rays**, **LedgerGuard** and **hookmend**

</div>
