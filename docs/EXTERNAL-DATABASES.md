# External Databases (PostgreSQL, MongoDB, Redis)

> **TEST MODE ONLY — FAKE MONEY.** This guide covers running the Rayspay stack against your own PostgreSQL, MongoDB, and Redis instances without editing `infra/docker-compose.yml`.

## Requirements

- **PostgreSQL 16** with the **`pgvector` (`vector`)** extension available on the server.
  - Two separate databases: one for LedgerGuard (`POSTGRES_DB`) and one for Rays Payments (`PAYMENTS_DB`).
  - Three separate non-superuser roles: `PAYMENTS_DB_USER`, `LEDGER_MIGRATOR_USER`, and `LEDGER_APP_USER`.
- **MongoDB 7** configured as a **replica set** (`hookmend` uses change streams for SSE and fails on standalone MongoDB).
- **Redis 7** (or compatible) reachable via `redis://` or TLS `rediss://`.
- **TLS:** certificate verification is always kept enabled. The external override (`infra/docker-compose.external-db.yml`) defaults PostgreSQL to `sslmode=verify-full`. Never disable certificate checks.

---

## 1. Prepare External PostgreSQL

Use [infra/postgres/prepare-external-postgres.sh](../infra/postgres/prepare-external-postgres.sh). It is idempotent and creates:

- `PAYMENTS_DB_USER` (non-superuser, `NOINHERIT`) owning `PAYMENTS_DB`
- `LEDGER_MIGRATOR_USER` (non-superuser, `NOINHERIT`) owning `POSTGRES_DB` (and `public`)
- `LEDGER_APP_USER` (non-superuser, `NOINHERIT`, owns zero tables; table grants are applied by `ledger-grants`)
- The `vector` extension in `POSTGRES_DB` (or verifies it is already enabled)
- `REVOKE ALL ON DATABASE ... FROM PUBLIC` and `REVOKE ALL ON SCHEMA public FROM PUBLIC`

### Privileges required for `PGADMIN_USER`

- **Minimum:** `LOGIN`, `CREATEDB`, and `CREATEROLE` (no `SUPERUSER` required to create the roles, databases, and schema restrictions).
- **`pgvector` note:** On PostgreSQL 16, `CREATE EXTENSION vector` normally requires superuser unless the provider marks it trusted or enables it via a console/allowlist. If `PGADMIN_USER` cannot create `vector`, enable `pgvector` in `POSTGRES_DB` once with a superuser or provider toggle, then re-run `prepare-external-postgres.sh` (it succeeds cleanly as the non-superuser admin).
- On PostgreSQL 16, `prepare-external-postgres.sh` omits `NOSUPERUSER` from `ALTER ROLE` (PG16 requires superuser even when re-specifying `NOSUPERUSER`), then explicitly checks that all three roles have `rolsuper=f`, `rolcreatedb=f`, `rolcreaterole=f`, `rolbypassrls=f`, and `rolinherit=f`.
- It also temporarily grants `PAYMENTS_DB_USER` and `LEDGER_MIGRATOR_USER` to `PGADMIN_USER` (required on PG16 to assign database/schema ownership without superuser) and revokes those memberships on exit.

### Run the setup script

Supply passwords via environment variables (never print them or pass them as CLI arguments).

First build the small `psql` client image ([infra/postgres/Dockerfile.psql-client](../infra/postgres/Dockerfile.psql-client)) because the upstream `pgvector/pgvector:0.8.7-pg16` image does **not** ship Debian `ca-certificates`:

```bash
docker build -t rayspay-psql-client:pg16 -f infra/postgres/Dockerfile.psql-client infra/postgres
```

**Bash (public CA certificate — uses `sslrootcert=system` automatically):**

```bash
export PGHOST="pg.example.internal"
export PGPORT="5432"
export PGSSLMODE="verify-full"
export PGADMIN_USER="rayspay_admin"
read -rsp "PGADMIN_PASSWORD: " PGADMIN_PASSWORD; echo
export PGADMIN_PASSWORD

set -a; source .env; set +a

docker run --rm \
  -v "$PWD/infra/postgres/prepare-external-postgres.sh:/opt/prep.sh:ro" \
  -e PGHOST -e PGPORT -e PGSSLMODE -e PGADMIN_USER -e PGADMIN_PASSWORD \
  -e POSTGRES_DB -e PAYMENTS_DB \
  -e PAYMENTS_DB_USER -e PAYMENTS_DB_PASSWORD \
  -e LEDGER_MIGRATOR_USER -e LEDGER_MIGRATOR_PASSWORD \
  -e LEDGER_APP_USER -e LEDGER_APP_PASSWORD \
  rayspay-psql-client:pg16 bash /opt/prep.sh
unset PGADMIN_PASSWORD
```

If your server uses a private or self-signed CA certificate, add `-v "/path/to/ca.crt:/certs/ca.crt:ro" -e PGSSLROOTCERT=/certs/ca.crt` to the `docker run` command (ensure the file is readable, e.g. `chmod 644`).

**Windows PowerShell (public CA certificate — uses `sslrootcert=system` automatically):**

```powershell
$env:PGHOST = "pg.example.internal"
$env:PGPORT = "5432"
$env:PGSSLMODE = "verify-full"
$env:PGADMIN_USER = "rayspay_admin"
$secure = Read-Host "PGADMIN_PASSWORD" -AsSecureString
$env:PGADMIN_PASSWORD = [System.Net.NetworkCredential]::new("", $secure).Password

# Load variables from .env without printing them
Get-Content .env | Where-Object { $_ -match '^[A-Za-z_][A-Za-z0-9_]*=' } | ForEach-Object {
  $k, $v = $_ -split '=', 2
  Set-Item -Path "Env:$k" -Value $v
}

docker run --rm `
  -v "${PWD}/infra/postgres/prepare-external-postgres.sh:/opt/prep.sh:ro" `
  -e PGHOST -e PGPORT -e PGSSLMODE -e PGADMIN_USER -e PGADMIN_PASSWORD `
  -e POSTGRES_DB -e PAYMENTS_DB `
  -e PAYMENTS_DB_USER -e PAYMENTS_DB_PASSWORD `
  -e LEDGER_MIGRATOR_USER -e LEDGER_MIGRATOR_PASSWORD `
  -e LEDGER_APP_USER -e LEDGER_APP_PASSWORD `
  rayspay-psql-client:pg16 bash /opt/prep.sh
Remove-Item Env:PGADMIN_PASSWORD
```

For a private or self-signed CA, also set `$env:PGSSLROOTCERT = "/certs/ca.crt"` and add ``-v "C:/path/to/ca.crt:/certs/ca.crt:ro" -e PGSSLROOTCERT``.

---

## 2. Configure `.env`

Start from `scripts/gen-dev-secrets.sh` / `.ps1` (or `.env.example`) so all app secrets and distinct DB passwords exist, then add your external connection settings to `.env`:

```dotenv
# External PostgreSQL (LedgerGuard + Payments)
LEDGER_DB_HOST=pg.example.internal
LEDGER_DB_PORT=5432
LEDGER_DB_SSLMODE=verify-full
POSTGRES_DB=rayspay_ledger_test
LEDGER_MIGRATOR_USER=ledgerguard_migrator
LEDGER_MIGRATOR_PASSWORD=<generated>
LEDGER_APP_USER=ledgerguard_app
LEDGER_APP_PASSWORD=<generated>

PAYMENTS_DB_HOST=pg.example.internal
PAYMENTS_DB_PORT=5432
PAYMENTS_DB_SSLMODE=verify-full
PAYMENTS_DB=rayspay_payments_test
PAYMENTS_DB_USER=rayspay_payments
PAYMENTS_DB_PASSWORD=<generated>

# External MongoDB replica set (change streams require replicaSet)
MONGODB_URI=mongodb://<user>:<pass>@mongo.example.internal:27017/hookmend?replicaSet=rs0&tls=true

# External Redis (use rediss:// for TLS)
REDIS_URL=rediss://default:<pass>@redis.example.internal:6379

# Required ONLY when using infra/docker-compose.external-db-ca.yml (private/self-signed CA)
# EXTERNAL_CA_CERT_FILE=/path/to/ca.crt
```

Notes:
- Leave `LEDGER_DB_JDBC_URL` / `PAYMENTS_DB_JDBC_URL` unset unless you need extra pgjdbc parameters:
  - In public-CA mode (`docker-compose.external-db.yml`), Java services use `sslmode=verify-full&sslfactory=org.postgresql.ssl.DefaultJavaSSLFactory` (JVM `cacerts` trust store, hostname still verified by `PgjdbcHostnameVerifier`), and libpq scripts (`prepare-external-postgres.sh`, `check-external-postgres.sh`, `apply-ledger-grants.sh`, test scripts) default `PGSSLROOTCERT=system`.
  - In custom-CA mode (`docker-compose.external-db-ca.yml`), `sslrootcert=/etc/ssl/rayspay/ca.crt` is used instead for both pgjdbc and libpq.
- When using `docker-compose.external-db.yml`, the bundled `postgres`, `mongo`, and `redis` services are assigned the `bundled-db-disabled` profile and do not start.

### Container CA Trust Stores

| Image | System CA bundle (`/etc/ssl/certs/ca-certificates.crt`) | Runtime trust store |
|:---|:---|:---|
| `pgvector/pgvector:0.8.7-pg16` | **Missing** (`ca-certificates` not installed) | Use `rayspay-psql-client:pg16` (`infra/postgres/Dockerfile.psql-client`, 148 CA certs) for external `psql` clients |
| `ghcr.io/yuvaraj-ui132/ledgerguard:v1.0.2` | Present (112 certs) | JVM `cacerts`: 117 trusted entries (`DefaultJavaSSLFactory`) |
| `ghcr.io/yuvaraj-ui132/rays-payments:v0.3.3` | Present (112 certs) | JVM `cacerts`: 117 trusted entries (`DefaultJavaSSLFactory`) |
| `ghcr.io/yuvaraj-ui132/hookmend:v2.1.2` | Present (118 certs) | Node `tls.rootCertificates`: 118 entries |

---

## 3. Start the Stack

Two preflight containers run automatically before the apps start and fail early with a clear error message (without printing URIs or passwords):
- `external-db-check-pg` ([check-external-postgres.sh](../infra/postgres/check-external-postgres.sh)) verifies connectivity, active TLS when `sslmode=verify-full`, and that `vector` is installed in `POSTGRES_DB`.
- `external-db-check-hookmend` ([check-external-hookmend.mjs](../infra/hookmend/check-external-hookmend.mjs)) verifies MongoDB reports a replica set (`hello.setName`) and Redis responds `PONG` over `redis://` or `rediss://`.

### With publicly trusted CA certificates

**Bash:**

```bash
docker compose --env-file .env \
  -f infra/docker-compose.yml \
  -f infra/docker-compose.external-db.yml \
  up -d --wait
```

**PowerShell:**

```powershell
docker compose --env-file .env `
  -f infra/docker-compose.yml `
  -f infra/docker-compose.external-db.yml `
  up -d --wait
```

### With a private or self-signed CA certificate

Set `EXTERNAL_CA_CERT_FILE` in `.env` (readable by non-root users inside containers, e.g. `chmod 644`), and add `-f infra/docker-compose.external-db-ca.yml`:

**Bash:**

```bash
docker compose --env-file .env \
  -f infra/docker-compose.yml \
  -f infra/docker-compose.external-db.yml \
  -f infra/docker-compose.external-db-ca.yml \
  up -d --wait
```

**PowerShell:**

```powershell
docker compose --env-file .env `
  -f infra/docker-compose.yml `
  -f infra/docker-compose.external-db.yml `
  -f infra/docker-compose.external-db-ca.yml `
  up -d --wait
```

To tear down the app stack (does **not** touch your external databases):

```bash
docker compose --env-file .env -f infra/docker-compose.yml -f infra/docker-compose.external-db.yml down
```

---

## 4. Run Verification Scripts Against External Databases

Both scripts detect `PAYMENTS_DB_HOST` / `LEDGER_DB_HOST` != `postgres` and run `psql` in `rayspay-psql-client:pg16` (built automatically by `docker-compose.external-db.yml`; override with `RAYSPAY_PSQL_CLIENT_IMAGE`), defaulting `PGSSLROOTCERT=system` when no `EXTERNAL_CA_CERT_FILE` is set. If the databases are on a separate Docker network, set `EXTERNAL_DB_NETWORK` (and `RAYSPAY_COMPOSE_FILES` if using overrides).

**Bash:**

```bash
RAYSPAY_COMPOSE_FILES="infra/docker-compose.yml,infra/docker-compose.external-db.yml,infra/docker-compose.e2e.yml" \
  node scripts/e2e-payment-flow.mjs
node scripts/test-ledger-db-privileges.mjs
```

**PowerShell:**

```powershell
$env:RAYSPAY_COMPOSE_FILES = "infra/docker-compose.yml,infra/docker-compose.external-db.yml,infra/docker-compose.e2e.yml"
node scripts/e2e-payment-flow.mjs
node scripts/test-ledger-db-privileges.mjs
```

---

## 5. Known Caveats & Upstream Notes

- **Cloud providers not directly tested:** Tested locally against separate PostgreSQL 16 (`pgvector` + `hostssl`), MongoDB 7 replica set (`requireTLS` + auth), and Redis 7 (TLS-only + `requirepass`) containers with a self-signed CA. Not tested directly against AWS RDS, Neon, Supabase, MongoDB Atlas, or Upstash.
- **Managed Redis TLS timeouts (`hookmend`):** `hookmend` uses `connectTimeout: 2000` ms on its BullMQ producer Redis connection (`packages/common/src/queue/index.js`) and silences `redisConnection.on('error', () => {})`. High-latency cross-region managed Redis over `rediss://` may need a larger timeout and error logging in the `hookmend` repo.
- **Standalone MongoDB (`hookmend`):** `hookmend` itself does not emit a replica-set-specific startup message before `createSseWatcher` runs; `external-db-check-hookmend` catches standalone MongoDB up front.
- **One-shot migrations (`Ledgerguard`):** `ledgerguard:v1.0.2` requires `run-ledger-migrate.sh` (`SPRING_MAIN_LAZY_INITIALIZATION=true`) and `UPDATE` on `break_triage_proposals` (see [LEDGER-DB-ROLES.md](./LEDGER-DB-ROLES.md)).
