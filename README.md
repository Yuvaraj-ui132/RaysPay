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

## Try It

**Prerequisites:** Docker Desktop running (allow **~1.5 GB+ extra RAM** for MongoDB, Redis, `hookmend`, and the demo receiver) and Node.js 20+.

1. **Generate local dev secrets** (creates a git-ignored `.env`):
   - **bash (Linux/macOS):**
     ```bash
     bash scripts/gen-dev-secrets.sh
     ```
   - **PowerShell (Windows):**
     ```powershell
     powershell -ExecutionPolicy Bypass -File scripts/gen-dev-secrets.ps1
     ```

2. **Start the stack:**
   ```bash
   docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
   ```

3. **Run the end-to-end demo** (fake money only):
   ```bash
   node scripts/demo.mjs
   ```

Example output:

```text
Rayspay demo (TEST MODE ONLY, fake money) — scenario: success
1. Created test merchant d09aa4ed-3e85-41aa-a2e8-095c113f3253 (key prefix: rk_test_0-y7...)
   Registered demo webhook endpoint (hookmend source: m-d09aa4ed-3e85-41aa-a2e8-095c113f3253)
2. Created payment 30696932-cd17-4fc7-9549-cb951f50a26c for Rs 100.00 (status: created)
3. Requested authorization from simulator (scenario: success)
4. Simulator callback arrived — payment is now "authorized"
5. Captured Rs 100.00 (fee: Rs 2.00, net to merchant: Rs 98.00)
6. Ledger after capture: clearing Rs 100.00, merchant Rs 98.00, platform fees Rs 2.00
7. Refunded Rs 100.00 (status: refunded)
8. Ledger after refund: clearing Rs 0.00, merchant Rs 0.00, platform fees Rs 0.00
9. Webhooks delivered to merchant-receiver: payment.created, payment.authorized, payment.captured, payment.refunded (signatures verified: YES)
Demo complete!
```

**Scenarios:** pass any scenario as an argument, for example `node scripts/demo.mjs insufficient_funds`. Valid values: `success` (default), `insufficient_funds`, `bank_timeout`, `late_callback`, `duplicate_callback`, `out_of_order`, `random`.

**Stop and clean up everything:**
```bash
docker compose --env-file .env -f infra/docker-compose.yml down -v
```

For manual `curl` steps, see [Manual curl walkthrough (bash)](./docs/API.md#manual-curl-walkthrough-bash).

## Live Dashboard

Once the Compose stack is running, open `http://127.0.0.1:3001` in a browser to create fake payments, pick simulator scenarios, capture/refund, and watch live status updates, LedgerGuard balances, and verified webhooks. See [docs/DASHBOARD.md](./docs/DASHBOARD.md) for the security model and known limits.

## Related Projects

- [LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard) — Java 21, Spring Boot, PostgreSQL ledger foundation
- [hookmend](https://github.com/Yuvaraj-ui132/hookmend) — Node 20, Express 5, MongoDB, Redis webhook reliability engine

## Security & Contributing

- Please review [SECURITY.md](./SECURITY.md) before reporting a security issue (use GitHub Private Vulnerability Reporting, not public issues).
- See [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) to contribute.
- Licensed under the [MIT License](./LICENSE).
