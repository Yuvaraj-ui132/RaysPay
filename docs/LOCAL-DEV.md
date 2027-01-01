# Local Development & Image Bumps

> **TEST MODE ONLY — FAKE MONEY.** Never enter real card, bank, or financial credentials.

## Prerequisites

- **Docker** and **Docker Compose v2** (allocate roughly **1.5 GB+ extra RAM** for the full stack including MongoDB 7 `rs0`, Redis 7, `hookmend v2.1.2`, `ledgerguard v1.0.2`, `rays-payments v0.7.0`, `rays-simulator v0.7.0`, `rays-checkout v0.7.0`, `merchant-receiver`, and `dashboard`)
- **Node.js 20+**

> **WARNING — LOCAL DEMO STACK ONLY.** `infra/docker-compose.yml` sets `ALLOW_PRIVATE_DOWNSTREAM=true` on `hookmend` and `PAYMENTS_ALLOW_INSECURE_WEBHOOKS=true` on `payments` so the demo can deliver webhooks to `http://merchant-receiver:4001`. **Never enable either flag on a public deployment.**

## 1. Generate local `.env` secrets

The `.env` file is git-ignored and holds random local secrets. Never print or commit it. Re-running either generator preserves an existing valid `OUTGOING_SECRETS_KEY` so stored Hookmend per-merchant webhook secrets remain readable; **losing or changing `OUTGOING_SECRETS_KEY` breaks decryption of secrets already stored in MongoDB** (requiring `down -v` for local test volumes).

**Linux / macOS (Bash):**

```bash
bash scripts/gen-dev-secrets.sh
```

**Windows (PowerShell):**

```powershell
powershell -ExecutionPolicy Bypass -File scripts/gen-dev-secrets.ps1
```

## 2. Start the platform stack

```bash
docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
```

Pinned images pulled from GHCR / Docker Hub (defined in the `x-images` block at the top of `infra/docker-compose.yml`):

- `ghcr.io/yuvaraj-ui132/rays-payments:v0.7.0` — listens on `http://127.0.0.1:8080` (`PAYMENTS_PORT`), with `OUTBOX_RELAY_ENABLED=true`.
- `ghcr.io/yuvaraj-ui132/rays-simulator:v0.7.0` — internal to the Docker network only.
- `ghcr.io/yuvaraj-ui132/rays-checkout:v0.7.0` — listens on `http://127.0.0.1:3002` (`CHECKOUT_PORT`), health endpoint `/health`.
- `ghcr.io/yuvaraj-ui132/ledgerguard:v1.0.2` — listens on `http://127.0.0.1:8081` (`LEDGER_PORT`), with Kafka, AI triage, and `/api/v1/dev/token` disabled.
- `ghcr.io/yuvaraj-ui132/hookmend:v2.1.2` — internal to the Docker network only.
- `pgvector/pgvector:0.8.7-pg16`, `mongo:7.0.50`, `redis:7.4.12-alpine` — internal data stores.

Built locally from this repo:

- `services/merchant-receiver` — listens on `http://127.0.0.1:4001` (`MERCHANT_RECEIVER_PORT`).
- `services/dashboard` — listens on `http://127.0.0.1:3001` (`DASHBOARD_PORT`). See [docs/DASHBOARD.md](./DASHBOARD.md).

On a fresh Postgres volume, `infra/postgres/init/01-init-payments-db.sh` creates the separate `rayspay_payments_test` database and `rayspay_payments` user, and `infra/postgres/init/02-init-ledger-roles.sh` creates the separate non-superuser `ledgerguard_migrator` and `ledgerguard_app` roles. One-shot `ledger-migrate` and `ledger-grants` containers run Flyway and apply table grants before `ledger` starts with `ledgerguard_app`. See [docs/LEDGER-DB-ROLES.md](./LEDGER-DB-ROLES.md) for the exact grant matrix, and [docs/EXTERNAL-DATABASES.md](./EXTERNAL-DATABASES.md) to use external PostgreSQL, MongoDB, and Redis servers.

## 3. Run the demo or end-to-end check

```bash
node scripts/demo.mjs
```

Or run the full end-to-end check (uses [infra/docker-compose.e2e.yml](../infra/docker-compose.e2e.yml) so `bank_timeout` and `late_callback` finish quickly while keeping demo defaults unchanged; literal values in the override cannot be overridden by `.env`):

```bash
docker compose --env-file .env -f infra/docker-compose.yml -f infra/docker-compose.e2e.yml up -d --wait
node scripts/e2e-payment-flow.mjs
```

After running E2E, switch back to default demo timings with:

```bash
docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
```

The standalone LedgerGuard contract smoke test now lives in [Yuvaraj-ui132/Rays](https://github.com/Yuvaraj-ui132/Rays).

## 4. Bumping pinned image versions

All external image tags are pinned in one place — the `x-images` block at the top of [infra/docker-compose.yml](../infra/docker-compose.yml):

1. Update the tag in `x-images` (never use `latest`).
2. Update the matching version in the table in [README.md](../README.md) (and `docs/DESIGN.md` / `docs/ARCHITECTURE.md` if applicable).
3. Test locally with `docker compose --env-file .env -f infra/docker-compose.yml down -v`, `up -d --wait` (plus `-f infra/docker-compose.e2e.yml` for `node scripts/e2e-payment-flow.mjs`), then default `up -d --wait` and `node scripts/demo.mjs`.
4. Open a pull request and wait for `End-to-End Payment Flow` to pass before merging.

## 5. Tear down

```bash
docker compose --env-file .env -f infra/docker-compose.yml down -v
```
