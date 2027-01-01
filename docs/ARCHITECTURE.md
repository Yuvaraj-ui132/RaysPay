# Rayspay Platform Architecture

> **TEST MODE ONLY — FAKE MONEY.** Rayspay never processes real currency, real cards, or real bank accounts.

See [docs/DESIGN.md](./DESIGN.md) for the platform design, money rules, and security model.

## Components and repo boundaries

Rayspay consumes the gateway, bank simulator, ledger, and webhook gateway as pinned container images. Only the demo merchant receiver, live dashboard, Compose wiring, demo script, and full-stack e2e tests live in this repo.

| Component | Source repo | Running image / path | Stack | Responsibility |
| --- | --- | --- | --- | --- |
| **Payments Gateway** | [Rays](https://github.com/Yuvaraj-ui132/Rays) | `ghcr.io/yuvaraj-ui132/rays-payments:v0.7.0` | Java 21, Spring Boot, PostgreSQL | Public `/v1` API, API keys, payment state machine, idempotency, fees, admin/audit APIs, LedgerGuard client, and lease-based outbox relay & `ledger_ops`. |
| **Payment Simulator** | [Rays](https://github.com/Yuvaraj-ui132/Rays) | `ghcr.io/yuvaraj-ui132/rays-simulator:v0.7.0` | Node 24, Express 5 | Synthetic bank authorization callbacks with configurable scenarios and delays. |
| **Hosted Checkout** | [Rays](https://github.com/Yuvaraj-ui132/Rays) | `ghcr.io/yuvaraj-ui132/rays-checkout:v0.7.0` | Node 24, Express 5, React 18, Vite | Customer-facing checkout UI (`127.0.0.1:3002`) calling `/internal/checkout/*` on `payments` with `CHECKOUT_INTERNAL_SECRET` HMAC. |
| **Ledger Service** | [LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard) | `ghcr.io/yuvaraj-ui132/ledgerguard:v1.0.2` | Java 21, Spring Boot, PostgreSQL | Double-entry accounting, accounts, balanced journals, and two-step reversals. |
| **Webhook Gateway** | [hookmend](https://github.com/Yuvaraj-ui132/hookmend) | `ghcr.io/yuvaraj-ui132/hookmend:v2.1.2` | Node 24, Express 5, MongoDB 7 (`rs0`), Redis 7 | Receives outbox events, validates schemas, signs webhooks, deduplicates deliveries, and retries merchants. |
| **Merchant Receiver** | This repo (`Rayspay`) | `services/merchant-receiver` | Node 20 (`node:http`) | Demo merchant endpoint that verifies `hookmend` HMAC signatures and keeps recent events in memory. |
| **Dashboard** | This repo (`Rayspay`) | `services/dashboard` | Node 24, Express 5, React 18, Vite | Live demo console using Server-Sent Events to show payments, merchant payable balance (`GET /v1/balances`), and webhooks. |

## Platform diagram

```mermaid
flowchart LR
  subgraph Rayspay["Rayspay (this repo)"]
    Browser["Browser (127.0.0.1:3001)"] --> Dashboard["dashboard"]
    Receiver["merchant-receiver"]
  end

  subgraph Rays["Rays (v0.7.0 images)"]
    Payments["rays-payments"]
    Simulator["rays-simulator"]
    Checkout["rays-checkout (127.0.0.1:3002)"]
  end

  subgraph LedgerRepo["LedgerGuard (v1.0.2 image)"]
    Ledger["ledgerguard"]
  end

  subgraph HookmendRepo["hookmend (v2.1.2 image)"]
    Hookmend["hookmend"]
    Mongo[("MongoDB 7 (rs0)")]
    Redis[("Redis 7")]
  end

  PG[("PostgreSQL 16 (pgvector)")]

  Dashboard -->|"REST + SSE poll"| Payments
  Dashboard -->|"read balances"| Ledger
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

## Payment states

- **`created`**: Payment created with test amount, currency, and idempotency key; no hold placed yet.
- **`authorized`**: Simulator approved a synthetic hold; no ledger journal has been posted.
- **`captured`**: 3-leg `PAYMENT` journal posted to LedgerGuard (clearing debit, merchant credit, fee credit).
- **`failed`**: Payment failed authorization (terminal state).
- **`refunded`**: Captured payment reversed in full via LedgerGuard two-step reversal (terminal state).

```text
created ──▶ authorized ──▶ captured ──▶ refunded
   │            │
   ▼            ▼
 failed       failed
```

## Build rules

Rayspay does not copy source code from Rays, LedgerGuard, or hookmend. All three are consumed as pinned images declared in the `x-images` block at the top of [infra/docker-compose.yml](../infra/docker-compose.yml).
