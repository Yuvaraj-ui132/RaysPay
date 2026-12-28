# LedgerGuard Least-Privilege Database Roles

LedgerGuard runs with two separate non-superuser PostgreSQL roles instead of the bootstrap `POSTGRES_USER`:

| Service | Role env var | Privileges |
|:---|:---|:---|
| `postgres` init (`infra/postgres/init/02-init-ledger-roles.sh`) | `POSTGRES_USER` | Creates the `vector` extension once, creates both roles, transfers ownership of `${POSTGRES_DB}` and schema `public` to the migrator role, and revokes `PUBLIC` access. |
| `ledger-migrate` (one-shot container) | `LEDGER_MIGRATOR_USER` (`ledgerguard_migrator`) | Non-superuser owner of `${POSTGRES_DB}` and schema `public`. Runs Flyway and Hibernate schema validation via [infra/postgres/run-ledger-migrate.sh](../infra/postgres/run-ledger-migrate.sh) with web server, outbox relay, scheduling, Kafka, and AI disabled, then exits `0`. |
| `ledger-grants` (one-shot container) | `LEDGER_MIGRATOR_USER` | Runs [infra/postgres/apply-ledger-grants.sh](../infra/postgres/apply-ledger-grants.sh) to apply the exact table and sequence grants to the runtime role. |
| `ledger` (runtime container) | `LEDGER_APP_USER` (`ledgerguard_app`) | `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`, owns zero tables, runs with `SPRING_FLYWAY_ENABLED=false`, and receives no migrator or superuser credentials. |

## Exact Runtime Table Grants

`infra/postgres/apply-ledger-grants.sh` resets privileges on all tables and sequences in `public` before applying the allowlist:

- **`SELECT` only:** `flyway_schema_history`
- **`SELECT, INSERT` only:** `journal_postings`, `audit_chain_events`, `processed_inbox_events`
- **`SELECT, INSERT, UPDATE`:** `accounts`, `journal_entries`, `journal_reversal_requests`, `idempotency_keys`, `outbox_events`, `settlement_batches`, `settlement_items`, `reconciliation_breaks`, `break_triage_proposals` (Hibernate issues a dirty-check `UPDATE` during flush in `ledgerguard:v1.0.2`), `adjustment_approvals`
- **`SELECT, INSERT, UPDATE, DELETE`:** `resolved_break_memories` (`UPSERT` on adjustment approval, and `DELETE` when an approved adjustment journal is reversed via `ApprovalService.onJournalReversed`)
- **Sequences:** `USAGE, SELECT` on all sequences in `public`
- **Schema `public`:** `USAGE` only (`CREATE` revoked from both `PUBLIC` and `ledgerguard_app`)

> **Note:** `ledgerguard:v1.0.2` requires `SPRING_MAIN_LAZY_INITIALIZATION=true` when `SPRING_MAIN_WEB_APPLICATION_TYPE=none` (otherwise `SecurityConfig` fails looking for `HandlerExceptionResolver`), and a scheduler thread keeps the JVM alive after startup completes. `infra/postgres/run-ledger-migrate.sh` sends `SIGTERM` once `Started LedgerGuardApplication` is logged and fails closed on any early exit or timeout. A future `Ledgerguard` release can add a dedicated migrate-and-exit flag to remove this wrapper.

## Fresh Volumes

Generate a new `.env` (which now includes `LEDGER_MIGRATOR_USER`, `LEDGER_MIGRATOR_PASSWORD`, `LEDGER_APP_USER`, and `LEDGER_APP_PASSWORD`) and start the stack:

```bash
bash scripts/gen-dev-secrets.sh
docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
```

Verify role flags, ownership, forbidden operations, capture, refund, and reversal precedent deletion:

```bash
node scripts/test-ledger-db-privileges.mjs
```

## Existing Volumes and External Databases

PostgreSQL only executes scripts in `/docker-entrypoint-initdb.d` when the data directory is empty.

- **Local test volumes (bundled `postgres`):** Do not try to migrate old volumes in place with `REASSIGN OWNED` — on PostgreSQL, `REASSIGN OWNED` from the bootstrap superuser fails on system-owned objects and the `vector` extension. Because this stack is test-mode only, recreate the local volume cleanly after regenerating `.env`:

  ```bash
  docker compose --env-file .env -f infra/docker-compose.yml down -v
  bash scripts/gen-dev-secrets.sh
  docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
  ```

  On Windows PowerShell, use `powershell -ExecutionPolicy Bypass -File scripts/gen-dev-secrets.ps1` instead of `gen-dev-secrets.sh`.

- **External PostgreSQL servers:** Use [infra/postgres/prepare-external-postgres.sh](../infra/postgres/prepare-external-postgres.sh) as documented in [docs/EXTERNAL-DATABASES.md](./EXTERNAL-DATABASES.md). It is idempotent and works from a non-superuser admin account with `CREATEDB` and `CREATEROLE` (once `pgvector` is enabled).
