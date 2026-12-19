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

Start PostgreSQL, LedgerGuard `v1.0.1`, the simulator, and the payments service (test mode only, fake money only):

```bash
# 1. Generate local .env with random dev secrets (Linux/macOS; on Windows run ./scripts/gen-dev-secrets.ps1)
bash scripts/gen-dev-secrets.sh

# 2. Start the stack
docker compose --env-file .env -f infra/docker-compose.yml up -d --wait

# 3. Bootstrap a test merchant (copy the printed apiKey once)
ADMIN_TOKEN="$(grep '^PAYMENTS_ADMIN_TOKEN=' .env | cut -d= -f2-)"
curl -sS -X POST http://127.0.0.1:8080/internal/merchants \
  -H "X-Admin-Token: ${ADMIN_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"name":"Demo Merchant"}'

# 4. Create -> confirm -> capture -> refund a fake payment (replace placeholders)
API_KEY="rk_test_xxx"
PAYMENT_ID="replace-with-payment-id"

curl -sS -X POST http://127.0.0.1:8080/v1/payments \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: demo-create-1" \
  -d '{"amountPaise":10000,"currency":"INR","merchantReference":"demo-1"}'

curl -sS -X POST "http://127.0.0.1:8080/v1/payments/${PAYMENT_ID}/confirm" \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: demo-confirm-1" \
  -d '{"testScenario":"success"}'

# Wait ~1 s for the simulator callback to mark the payment "authorized", then:
curl -sS "http://127.0.0.1:8080/v1/payments/${PAYMENT_ID}" \
  -H "Authorization: Bearer ${API_KEY}"

curl -sS -X POST "http://127.0.0.1:8080/v1/payments/${PAYMENT_ID}/capture" \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "Idempotency-Key: demo-capture-1"

curl -sS -X POST "http://127.0.0.1:8080/v1/payments/${PAYMENT_ID}/refunds" \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "Idempotency-Key: demo-refund-1"

# 5. Clean up
docker compose --env-file .env -f infra/docker-compose.yml down -v
```

## Related Projects

- [LedgerGuard](https://github.com/Yuvaraj-ui132/Ledgerguard) — Java 21, Spring Boot, PostgreSQL ledger foundation
- [hookmend](https://github.com/Yuvaraj-ui132/hookmend) — Node 20, Express 5, MongoDB, Redis webhook reliability engine

## Security & Contributing

- Please review [SECURITY.md](./SECURITY.md) before reporting a security issue (use GitHub Private Vulnerability Reporting, not public issues).
- See [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) to contribute.
- Licensed under the [MIT License](./LICENSE).
