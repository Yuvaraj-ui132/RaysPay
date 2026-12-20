# Local Development & Ledger Contract Smoke Test

> **TEST MODE ONLY — FAKE MONEY.** Never enter real card, bank, or financial credentials.

## Prerequisites

- **Docker** and **Docker Compose v2** (allocate roughly **1.5 GB+ extra RAM** for the full stack including MongoDB 7 `rs0`, Redis 7, `hookmend v1.0.0`, and `merchant-receiver`)
- **Node.js 20+**

> **WARNING — LOCAL DEMO STACK ONLY.** `infra/docker-compose.yml` sets `ALLOW_PRIVATE_DOWNSTREAM=true` on `hookmend` and `PAYMENTS_ALLOW_INSECURE_WEBHOOKS=true` on `payments` so the demo can deliver webhooks to `http://merchant-receiver:4001`. **Never enable either flag on a public deployment.**

## 1. Generate local `.env` secrets

The `.env` file is git-ignored and holds random local secrets (`JWT_SECRET`, `AUDIT_HMAC_SECRET`, `POSTGRES_PASSWORD`). Never print or commit it.

**Linux / macOS (Bash):**

```bash
./scripts/gen-dev-secrets.sh
```

**Windows (PowerShell):**

```powershell
.\scripts\gen-dev-secrets.ps1
```

## 2. Start PostgreSQL, LedgerGuard `v1.0.1`, and Payments Service

```bash
docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
```

- PostgreSQL (`pgvector/pgvector:0.8.7-pg16`) is internal to the Docker network (no host port published). On a fresh volume, `infra/postgres/init/01-init-payments-db.sh` runs via `/docker-entrypoint-initdb.d` to create the separate `rayspay_payments_test` database and `rayspay_payments` user.
  - **Important:** `docker-entrypoint-initdb.d` scripts run **only when the Postgres data volume is empty**. If you already have an existing volume from an earlier run, recreate it with `docker compose --env-file .env -f infra/docker-compose.yml down -v` before starting again. In production, LedgerGuard and `services/payments` run against separate database instances.
- LedgerGuard (`ghcr.io/yuvaraj-ui132/ledgerguard:v1.0.1`) listens on `http://127.0.0.1:8081` only (`LEDGER_PORT`), with Kafka, AI triage, and `/api/v1/dev/token` disabled. `v1.0.1` fixed the `v1.0.0` Metaspace startup issue (default `-XX:MaxMetaspaceSize=192m`), so no `JAVA_OPTS` override is needed.
- `services/payments` listens on `http://127.0.0.1:8080` only (`PAYMENTS_PORT`).
- `services/dashboard` listens on `http://127.0.0.1:3001` only (`DASHBOARD_PORT`). See [docs/DASHBOARD.md](./DASHBOARD.md).

## 3. Run the contract smoke test

```bash
node scripts/ledger-smoke-test.mjs
```

The script self-signs short-lived (5-minute) HS256 JWTs with `node:crypto` and verifies account creation, 3-leg `PAYMENT` capture, idempotency replay, invalid-journal rejections, two-step refund + same-identity rejection, `401`/`403` auth enforcement, and contract alignment with [docs/LEDGER-CONTRACT.md](./LEDGER-CONTRACT.md).

## 4. Tear down

```bash
docker compose --env-file .env -f infra/docker-compose.yml down -v
```
