# Local Development & Ledger Contract Smoke Test

> **TEST MODE ONLY — FAKE MONEY.** Never enter real card, bank, or financial credentials.

## Prerequisites

- **Docker** and **Docker Compose v2**
- **Node.js 20+**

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

## 2. Start PostgreSQL and LedgerGuard `v1.0.1`

```bash
docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
```

- PostgreSQL (`pgvector/pgvector:0.8.7-pg16`) is internal to the Docker network (no host port published).
- LedgerGuard (`ghcr.io/yuvaraj-ui132/ledgerguard:v1.0.1`) listens on `http://127.0.0.1:8081` only (`LEDGER_PORT`), with Kafka, AI triage, and `/api/v1/dev/token` disabled. `v1.0.1` fixed the `v1.0.0` Metaspace startup issue (default `-XX:MaxMetaspaceSize=192m`), so no `JAVA_OPTS` override is needed.

## 3. Run the contract smoke test

```bash
node scripts/ledger-smoke-test.mjs
```

The script self-signs short-lived (5-minute) HS256 JWTs with `node:crypto` and verifies account creation, 3-leg `PAYMENT` capture, idempotency replay, invalid-journal rejections, two-step refund + same-identity rejection, `401`/`403` auth enforcement, and contract alignment with [docs/LEDGER-CONTRACT.md](./LEDGER-CONTRACT.md).

## 4. Tear down

```bash
docker compose --env-file .env -f infra/docker-compose.yml down -v
```
