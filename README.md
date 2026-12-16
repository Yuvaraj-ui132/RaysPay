# Rayspay

> **⚠️ TEST MODE ONLY — FAKE MONEY**
>
> Rayspay is a **simulated payment platform** that runs strictly in **TEST MODE ONLY** with **FAKE MONEY**.
> **Never enter real card numbers, real bank account details, or real financial credentials anywhere in this system.**

**Status:** Early development (repository skeleton only; no application code yet).

Rayspay combines double-entry ledger accounting and reliable webhook infrastructure into a sandbox payment platform built for testing payment flows, failure modes, and ledger integrity end to end.

## Planned Architecture

1. **Gateway (`services/gateway`)**: Node 20, Express 5, MongoDB, and Redis API edge and webhook delivery engine built on [hookmend](https://github.com/Yuvaraj-ui132/hookmend).
2. **Ledger (`services/ledger`)**: Java 21, Spring Boot, and PostgreSQL double-entry ledger and payment state core built on [LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard).
3. **Simulator (`services/simulator`)**: Deterministic fake processor returning synthetic authorization, capture, failure, and refund outcomes.
4. **Dashboard (`dashboard`)**: React + Vite developer console for inspecting test payments, ledger entries, and webhook deliveries.
5. **Payment Lifecycle**: Payments transition across `created`, `authorized`, `captured`, `failed`, and `refunded` states.
6. **Documentation (`docs`)**: Architecture specifications and operational runbooks — see [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md).
7. **v1 Design (`docs/DESIGN.md`)**: Detailed v1 system design, money rules, API contract, and build order — see [docs/DESIGN.md](./docs/DESIGN.md).

## Related Projects

- [LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard) — Java 21, Spring Boot, PostgreSQL ledger foundation
- [hookmend](https://github.com/Yuvaraj-ui132/hookmend) — Node 20, Express 5, MongoDB, Redis webhook reliability engine

## Security & Contributing

- Please review [SECURITY.md](./SECURITY.md) before reporting a security issue (use GitHub Private Vulnerability Reporting, not public issues).
- See [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) to contribute.
- Licensed under the [MIT License](./LICENSE).
