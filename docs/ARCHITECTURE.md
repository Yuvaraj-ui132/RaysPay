# Rayspay Architecture

> **TEST MODE ONLY — FAKE MONEY.** Rayspay never processes real currency, real cards, or real bank accounts.

See [docs/DESIGN.md](./DESIGN.md) for the full v1 system design, money rules, API contract, and build order.

## Components

| Component | Path | Stack | Responsibility |
| --- | --- | --- | --- |
| **Ledger Service** | Docker image `ghcr.io/yuvaraj-ui132/ledgerguard:v1.0.1` | Java 21, Spring Boot, PostgreSQL | Double-entry accounting, accounts, balanced journals, and two-step reversals (built on [LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard)). |
| **Payments Service** | `services/payments` | Java 21, Spring Boot, PostgreSQL, Flyway | Public `/v1` API, API keys, payment state machine, idempotency, LedgerGuard client, and transactional outbox relay. |
| **Webhook Gateway** | Docker image `ghcr.io/yuvaraj-ui132/hookmend:v1.0.0` | Node 20, Express 5, MongoDB 7 (`rs0`), Redis 7 | Receives outbox events, signs webhooks, deduplicates deliveries, and retries merchants (built on [hookmend](https://github.com/Yuvaraj-ui132/hookmend)). |
| **Payment Simulator** | `services/simulator` | Node 20, Express 5 | Synthetic bank authorization callbacks with configurable scenarios and delays. |
| **Merchant Receiver** | `services/merchant-receiver` | Node 20 (`node:http`) | Demo merchant endpoint that verifies `hookmend` HMAC signatures and stores recent events in memory. |
| **Dashboard** | `services/dashboard` | Node 20, Express 5, React 18, Vite | Live demo console using Server-Sent Events to display payments, LedgerGuard balances, and webhooks. |

## Payment States

Every simulated payment follows a strict, auditable state machine:

- **`created`**: Payment intent initialized with test amount, currency, and idempotency key; no hold placed yet.
- **`authorized`**: Simulator approved a synthetic hold; funds are reserved in the test ledger.
- **`captured`**: Authorized test funds are settled and recorded as final debit/credit ledger entries.
- **`failed`**: Payment failed validation, authorization, or capture (terminal failure state).
- **`refunded`**: Previously `captured` test funds are reversed via compensating ledger entries.

### Allowed Transitions

```text
created ──▶ authorized ──▶ captured ──▶ refunded
   │            │
   ▼            ▼
 failed       failed
```

## Build rules

Rayspay consumes LedgerGuard and hookmend as services at pinned released versions; their code is not copied into this repo.
