<a id="readme-top"></a>

<!-- PROJECT SHIELDS -->
<div align="center">

[![CI][ci-shield]][ci-url]
[![Dashboard Service][dashboard-shield]][dashboard-url]
[![Merchant Receiver][receiver-shield]][receiver-url]
[![End-to-End Payment Flow][e2e-shield]][e2e-url]
[![MIT License][license-shield]][license-url]

</div>

<!-- PROJECT LOGO -->
<br />
<div align="center">
  <a href="https://github.com/Yuvaraj-ui132/RaysPay">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/rayspay-logo-dark.png">
      <source media="(prefers-color-scheme: light)" srcset="./docs/assets/rayspay-logo-light.png">
      <img alt="Rayspay" src="./docs/assets/rayspay-logo-light.png" width="280">
    </picture>
  </a>

  <p align="center">
    Test-mode (fake money) payment platform uniting <strong>Rays</strong> (gateway, bank simulator &amp; hosted checkout), <strong>LedgerGuard</strong> (double-entry ledger), and <strong>hookmend</strong> (webhook delivery) with a live dashboard.
    <br />
    <a href="./docs/README.md"><strong>Explore the docs »</strong></a>
    <br />
    <br />
    <a href="#architecture">Architecture</a>
    &middot;
    <a href="https://github.com/Yuvaraj-ui132/RaysPay/issues/new?template=bug_report.yml">Report Bug</a>
    &middot;
    <a href="https://github.com/Yuvaraj-ui132/RaysPay/issues/new?template=feature_request.yml">Request Feature</a>
  </p>
</div>

> **TEST MODE ONLY — FAKE MONEY.** Never enter real card numbers or bank details. Rayspay is a learning and portfolio project, not a licensed payment service.

<div align="center">
  <img src="docs/img/demo.gif" width="900" alt="Rayspay end-to-end demo (test mode, pretend money): Try demo, successful payment, capture, verified webhooks, refund, hosted checkout, and failed payment">
  <br>
  <sub>End-to-end sandbox walkthrough (<strong>test mode — pretend money only</strong>): Try demo &rarr; payment &rarr; capture &amp; verified webhooks &rarr; refund &rarr; hosted checkout &rarr; failed payment.</sub>
</div>

<!-- TABLE OF CONTENTS -->
<details>
  <summary>Table of Contents</summary>
  <ol>
    <li>
      <a href="#about-the-project">About The Project</a>
      <ul>
        <li><a href="#at-a-glance">At a Glance</a></li>
        <li><a href="#architecture">Architecture</a></li>
        <li><a href="#parts-of-the-platform">Parts of the Platform</a></li>
        <li><a href="#built-with">Built With</a></li>
      </ul>
    </li>
    <li>
      <a href="#getting-started">Getting Started</a>
      <ul>
        <li><a href="#prerequisites">Prerequisites</a></li>
        <li><a href="#installation">Installation</a></li>
      </ul>
    </li>
    <li>
      <a href="#usage--verification">Usage &amp; Verification</a>
      <ul>
        <li><a href="#screens">Screens</a></li>
        <li><a href="#known-limitations">Known Limitations</a></li>
      </ul>
    </li>
    <li><a href="#roadmap">Roadmap</a></li>
    <li><a href="#contributing">Contributing</a></li>
    <li><a href="#security">Security</a></li>
    <li><a href="#license">License</a></li>
    <li><a href="#contact">Contact</a></li>
  </ol>
</details>

<!-- ABOUT THE PROJECT -->
## About The Project

<div align="center">
  <img src="docs/img/dashboard-overview.png" width="900" alt="Rayspay live dashboard showing session metrics, LedgerGuard balances, recent payments, and verified webhooks">
</div>

Payment systems fail when balances drift, callbacks arrive out of order, or webhooks disappear. **Rayspay** wires three standalone backend repositories together into one runnable local stack so you can create fake-money payments, trigger failure scenarios, inspect balanced ledger postings, and watch verified HMAC webhooks arrive live over Server-Sent Events.

### At a Glance

<div align="center">

| 5 | 17 | 4 | 12 |
|:---:|:---:|:---:|:---:|
| **Pinned service images**<br>Rays gateway, simulator, checkout, LedgerGuard, hookmend | **Dashboard tests**<br>passing in CI (`2` files) | **Receiver tests**<br>passing in CI (`1` file) | **End-to-end checks**<br>passing in CI |

<sub>Counts come from the latest CI runs on `main` (`3d784e6`). Gateway, simulator, checkout, and ledger suites run in their own repositories.</sub>

</div>

### Architecture

```mermaid
flowchart LR
  subgraph Rayspay["Rayspay (this repo)"]
    Browser["Browser (127.0.0.1:3001)"] --> Dashboard["dashboard"]
    Receiver["merchant-receiver"]
  end
  subgraph Rays["Rays (pinned v0.7.0 in compose)"]
    Payments["rays-payments"]
    Simulator["rays-simulator"]
    Checkout["rays-checkout (127.0.0.1:3002)"]
  end
  subgraph LedgerRepo["LedgerGuard (pinned v1.0.2)"]
    Ledger["ledgerguard"]
  end
  subgraph HookmendRepo["hookmend (pinned v2.1.2 in compose)"]
    Hookmend["hookmend"]
    Mongo[("MongoDB 7 (rs0)")]
    Redis[("Redis 7")]
  end
  PG[("PostgreSQL 16 (pgvector)")]
  Dashboard -->|"REST + SSE poll"| Payments
  Dashboard -->|"GET /v1/balances"| Payments
  Dashboard -->|"read /events"| Receiver
  Checkout -->|"HMAC /internal/checkout/*"| Payments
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

### Parts of the Platform

| Part | Pinned in `infra/docker-compose.yml` | Stripe-world equivalent | Docs & Source |
| :--- | :--- | :--- | :--- |
| **Rays gateway** | `rays-payments:v0.7.0` | PaymentIntents API | [Rays](https://github.com/Yuvaraj-ui132/Rays) · [API docs](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/API.md) |
| **Rays simulator** | `rays-simulator:v0.7.0` | Test-mode card network / bank | [Rays](https://github.com/Yuvaraj-ui132/Rays) · [Simulator docs](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/SIMULATOR.md) |
| **Rays checkout** | `rays-checkout:v0.7.0` | Stripe Checkout (hosted page) | [Rays](https://github.com/Yuvaraj-ui132/Rays) · [Checkout docs](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/CHECKOUT.md) |
| **LedgerGuard** | `ledgerguard:v1.0.2` | Internal double-entry ledger | [LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard) · [Contract](https://github.com/Yuvaraj-ui132/Rays/blob/main/docs/LEDGER-CONTRACT.md) |
| **hookmend** | `hookmend:v2.1.2` | Webhook delivery system | [hookmend](https://github.com/Yuvaraj-ui132/hookmend) · [Webhooks](./docs/WEBHOOKS.md) |
| **Dashboard** | `services/dashboard` (built locally) | Dashboard (demo slice) | [Source](./services/dashboard) · [Docs](./docs/DASHBOARD.md) |
| **Merchant receiver** | `services/merchant-receiver` (built locally) | Your webhook endpoint | [Source](./services/merchant-receiver) |

External image tags live together in the `x-images` block at the top of `infra/docker-compose.yml` (no `latest` tags).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Built With

[![Node.js][node-shield]][node-url] [![Express][express-shield]][express-url] [![React][react-shield]][react-url] [![Vite][vite-shield]][vite-url] [![PostgreSQL][postgres-shield]][postgres-url] [![MongoDB][mongo-shield]][mongo-url] [![Redis][redis-shield]][redis-url] [![Docker][docker-shield]][docker-url]

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- GETTING STARTED -->
## Getting Started

### Prerequisites

* **Docker Desktop / Docker Compose v2** (allocate roughly **1.5 GB+ extra RAM** for MongoDB, Redis, `hookmend`, `LedgerGuard`, and `Rays`)
* **Node.js `>= 20`**

### Installation

1. Generate local dev secrets into a git-ignored `.env`:
   * **PowerShell:**
     ```powershell
     powershell -ExecutionPolicy Bypass -File scripts/gen-dev-secrets.ps1
     ```
   * **Bash:**
     ```sh
     bash scripts/gen-dev-secrets.sh
     ```
2. Start the stack (pulls pinned images; builds dashboard and receiver):
   ```sh
   docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
   ```
3. Run the guided end-to-end demo script:
   ```sh
   node scripts/demo.mjs
   ```
   Open the dashboard at `http://127.0.0.1:3001`, hosted checkout at `http://127.0.0.1:3002/c/<token>` (after creating a session via `POST /v1/checkout/sessions`), gateway API at `http://127.0.0.1:8080`, and ledger at `http://127.0.0.1:8081`.

<details>
<summary>Sample output from <code>node scripts/demo.mjs</code></summary>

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

```sh
docker compose --env-file .env -f infra/docker-compose.yml down -v
```

To bump a pinned image version, update its tag in `x-images` in `infra/docker-compose.yml`, update the table above, restart with `up -d --wait`, and verify with `node scripts/e2e-payment-flow.mjs` and `node scripts/demo.mjs`.

</details>

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- USAGE & VERIFICATION -->
## Usage & Verification

Run the local test suites and platform checks:

```sh
# Dashboard tests (17 passed across 2 files in CI) + production build
cd services/dashboard
npm ci
npm test
npm run build

# Merchant receiver tests (4 passed in 1 file in CI)
cd services/merchant-receiver
npm ci
npm test

# Full Compose end-to-end flow (uses infra/docker-compose.e2e.yml short timings without changing demo defaults; 12 PASS checks in CI)
docker compose --env-file .env -f infra/docker-compose.yml -f infra/docker-compose.e2e.yml up -d --wait
node scripts/e2e-payment-flow.mjs
```

### Screens

<table><tr>
<td width="50%" align="center" valign="top"><img src="docs/img/payments-list.png" alt="Payments list with status filter chips, copyable IDs, scenarios, and Capture/Refund actions"><br><sub>Payments list: filter by status, copy payment IDs, and run Capture or Refund.</sub></td>
<td width="50%" align="center" valign="top"><img src="docs/img/webhooks-feed.png" alt="Webhooks feed showing live event types and Signature verified badges"><br><sub>Webhooks feed: live events delivered via hookmend with verified HMAC signatures.</sub></td>
</tr></table>

### Known Limitations

- **Fake money only:** No real cards, banks, UPI, or payouts. `ALLOW_PRIVATE_DOWNSTREAM=true` and `PAYMENTS_ALLOW_INSECURE_WEBHOOKS=true` are enabled for the local demo stack only.
- **Webhook encryption key (`OUTGOING_SECRETS_KEY`):** `rays-payments:v0.7.0` requests per-merchant outgoing signing secrets from `hookmend v2.1.2` (encrypted in MongoDB with AES-256-GCM). **Losing or changing `OUTGOING_SECRETS_KEY` breaks decryption of stored secrets** and requires recreating the Hookmend MongoDB volume (`down -v`) or re-encrypting offline.
- **Shared ingest secret env var:** All merchant sources created by `rays-payments` reference `RAYSPAY_INGEST_SECRET`.
- **Proxy header trust (`PAYMENTS_TRUST_PROXY_HOPS=1`):** The dashboard overwrites browser-supplied `X-Forwarded-For` with the direct client socket IP before calling Rays. **This is safe only while Rays port `8080` stays private** (`127.0.0.1` / internal Docker network).
- **Dashboard auth (`DEMO_MODE=false`):** No shared merchant or `PAYMENTS_ADMIN_TOKEN` is given to the dashboard; merchants authenticate via `HttpOnly; SameSite=Strict` session cookies (public signup off by default: `PAYMENTS_AUTH_SIGNUP_ENABLED=false`).
- **No DB locks held during HTTP calls:** As of **Rays `v0.7.0`** (Flyway `V8`–`V11`), `OutboxRelay`, webhook register/delete, `confirm`, checkout start, capture, auto-capture, refund, and bcrypt signup/login all run slow/outbound work **outside** database transactions. Capture/refund returning `503` remain `PENDING` and may complete later; unknown outcomes and repeated non-ledger failures move to `NEEDS_REVIEW` (blocking new ops on the payment until retried via `POST /v1/admin/ledger-ops/{id}/retry` or closed with an audited reason via `POST /v1/admin/ledger-ops/{id}/close`; closing does not call LedgerGuard or mutate `payments.status`). Disabling a merchant revokes its sessions and blocks viewing and paying unpaid hosted checkout sessions (`404 NOT_FOUND`).
- **Sandbox reversal approver:** Automatic approval by `rayspay-sandbox-approver` satisfies LedgerGuard's distinct-identity check for test mode only; it is not real four-eyes control.
- **Dashboard polls once a second:** Polls `payments`, `LedgerGuard`, and `merchant-receiver` roughly every second while a browser is connected; caps concurrent SSE streams at `20`.
- **In-memory simulator callbacks:** Pending callbacks live in memory and are lost if `rays-simulator` restarts.
- **Single demo merchant:** The dashboard creates one demo merchant on startup and computes KPIs from its last `100` payments.
- **Checkout session checks in E2E:** `scripts/e2e-payment-flow.mjs` tests the payment, ledger, hookmend, and dashboard SSE loop; full hosted checkout e2e runs in `Yuvaraj-ui132/Rays`.
- **"Try demo" multi-visitor mode (`DEMO_MODE=true`):** Opt-in via `infra/docker-compose.demo.yml` (default `DEMO_MODE=false` stays single-merchant). Disables demo merchants/webhooks on expiry and restart; **LedgerGuard entries are permanent**. See [docs/DEMO-MODE.md](./docs/DEMO-MODE.md).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- ROADMAP -->
## Roadmap

- [x] Hosted checkout page (`services/checkout`) — pinned as `rays-checkout:v0.7.0` on `127.0.0.1:3002`
- [x] Multi-merchant admin API & configurable `fee_payer` — shipped in **Rays `v0.2.0`** / pinned `v0.7.0`
- [x] Append-only SHA-256 hash-chained admin audit log — shipped in **Rays `v0.2.0`** / pinned `v0.7.0`
- [x] Per-merchant Draft-07 webhook schema provisioning & `v2.1.2` replay-safe HMAC — pinned via **Rays `v0.7.0`** & **hookmend `v2.1.2`**
- [x] Upgrade `infra/docker-compose.yml` to **Rays `v0.7.0`** (incl. `rays-checkout`) and **hookmend `v2.1.2`**
- [x] Per-merchant outgoing webhook signing secrets end-to-end (**Rays `v0.4.0+`**, **hookmend `v2.1.2`**, `merchant-receiver` per-merchant store)
- [x] Non-transactional `OutboxRelay`, webhook sync, confirm, and checkout start (**Rays `v0.5.0`**, Flyway `V8`)
- [x] Non-transactional capture, auto-capture, and refund via durable `ledger_ops` (**Rays `v0.6.0`**, Flyway `V9`)
- [x] Audited `NEEDS_REVIEW` close endpoint & `CVE-2026-124747` Alpine patch (**Rays `v0.6.1`**, Flyway `V10`)
- [x] Block unpaid hosted checkout sessions of disabled merchants (**Rays `v0.6.2`**)
- [x] Merchant signup, login, logout, and hashed sessions (**Rays `v0.7.0`**, Flyway `V11`; dashboard `HttpOnly; SameSite=Strict` cookie login without `PAYMENTS_ADMIN_TOKEN`)
- [ ] Operator admin panel UI over merchants, reversals, and webhook deliveries
- [ ] Contributor walkthrough covering all repos running together

See the [open issues][issues-url] for tracked items.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTRIBUTING -->
## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) for workflow, hygiene rules, and PR expectations.

## Security

See [SECURITY.md](./SECURITY.md) for the security policy and vulnerability disclosure instructions. Never open a public issue for security reports.

## License

Distributed under the MIT License. See [LICENSE](./LICENSE) for details.

## Contact

Yuvaraj Murkunde · [GitHub][github-profile] · [yuvarajbmbm@gmail.com](mailto:yuvarajbmbm@gmail.com)

Project Link: [https://github.com/Yuvaraj-ui132/RaysPay](https://github.com/Yuvaraj-ui132/RaysPay)

Docs: [docs/README.md](./docs/README.md) · [docs/DESIGN.md](./docs/DESIGN.md) · [docs/LOCAL-DEV.md](./docs/LOCAL-DEV.md)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- MARKDOWN LINKS & IMAGES -->
[ci-shield]: https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/ci.yml/badge.svg
[ci-url]: https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/ci.yml
[dashboard-shield]: https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/dashboard.yml/badge.svg
[dashboard-url]: https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/dashboard.yml
[receiver-shield]: https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/merchant-receiver.yml/badge.svg
[receiver-url]: https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/merchant-receiver.yml
[e2e-shield]: https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/e2e.yml/badge.svg
[e2e-url]: https://github.com/Yuvaraj-ui132/RaysPay/actions/workflows/e2e.yml
[license-shield]: https://img.shields.io/badge/license-MIT-0b1220.svg?style=flat-square
[license-url]: ./LICENSE
[issues-url]: https://github.com/Yuvaraj-ui132/RaysPay/issues
[github-profile]: https://github.com/Yuvaraj-ui132
[node-shield]: https://img.shields.io/badge/Node.js-20%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white
[node-url]: https://nodejs.org/
[express-shield]: https://img.shields.io/badge/Express-5.3.0-000000?style=flat-square&logo=express&logoColor=white
[express-url]: https://expressjs.com/
[react-shield]: https://img.shields.io/badge/React-18.3.1-20232A?style=flat-square&logo=react&logoColor=61DAFB
[react-url]: https://react.dev/
[vite-shield]: https://img.shields.io/badge/Vite-6.4.6-646CFF?style=flat-square&logo=vite&logoColor=white
[vite-url]: https://vite.dev/
[postgres-shield]: https://img.shields.io/badge/PostgreSQL-16_%2B_pgvector-4169E1?style=flat-square&logo=postgresql&logoColor=white
[postgres-url]: https://www.postgresql.org/
[mongo-shield]: https://img.shields.io/badge/MongoDB-7.0.50_rs0-47A248?style=flat-square&logo=mongodb&logoColor=white
[mongo-url]: https://www.mongodb.com/
[redis-shield]: https://img.shields.io/badge/Redis-7.4.12-DC382D?style=flat-square&logo=redis&logoColor=white
[redis-url]: https://redis.io/
[docker-shield]: https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white
[docker-url]: https://www.docker.com/
