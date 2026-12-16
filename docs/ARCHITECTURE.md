# Rayspay Architecture

> **TEST MODE ONLY — FAKE MONEY.** Rayspay never processes real currency, real cards, or real bank accounts.

See [docs/DESIGN.md](./DESIGN.md) for the full v1 system design, money rules, API contract, and build order.

## Planned Components

| Component | Path | Planned Stack | Responsibility |
| --- | --- | --- | --- |
| **Ledger Service** | `services/ledger` | Java 21, Spring Boot, PostgreSQL | Double-entry accounting, immutable ledger entries, payment state persistence (built on [LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard)). |
| **Gateway Service** | `services/gateway` | Node 20, Express 5, MongoDB, Redis | Public test API, request validation, idempotency caching, and reliable webhook delivery (built on [hookmend](https://github.com/Yuvaraj-ui132/hookmend)). |
| **Payment Simulator** | `services/simulator` | Simulated processor | Synthetic authorization, capture, failure, and refund responses with configurable test scenarios. |
| **Dashboard** | `dashboard` | React, Vite | Developer console for inspecting test payments, ledger balances, and webhook logs. |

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
