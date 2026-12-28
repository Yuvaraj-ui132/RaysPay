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

## Upgrading an Existing Volume (Without `down -v`)

PostgreSQL only executes scripts in `/docker-entrypoint-initdb.d` when the data directory is empty. To migrate an existing `rayspay_ledger_pgdata` volume in place:

1. Add `LEDGER_MIGRATOR_USER`, `LEDGER_MIGRATOR_PASSWORD`, `LEDGER_APP_USER`, and `LEDGER_APP_PASSWORD` to `.env` (distinct random passwords; keep `POSTGRES_USER` and `POSTGRES_PASSWORD` unchanged).
2. Stop the `ledger` container so nothing holds open connections during ownership transfer, then recreate `postgres` so it receives the new env vars and mounted `02-init-ledger-roles.sh` script (existing data is preserved):

   ```bash
   docker compose --env-file .env -f infra/docker-compose.yml stop ledger
   docker compose --env-file .env -f infra/docker-compose.yml up -d --wait postgres
   ```

3. Run the init script inside the running `postgres` container (it is idempotent) to create the roles and transfer ownership of the database and schema `public`:

   ```bash
   docker compose --env-file .env -f infra/docker-compose.yml exec -T \
     postgres bash /docker-entrypoint-initdb.d/02-init-ledger-roles.sh
   ```

4. Reassign ownership of existing tables, sequences, views, and functions in `public` from the old `POSTGRES_USER` to `LEDGER_MIGRATOR_USER` (replace values from `.env`):

   ```bash
   docker compose --env-file .env -f infra/docker-compose.yml exec -T \
     postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
     -v old_owner="$POSTGRES_USER" -v new_owner="$LEDGER_MIGRATOR_USER" <<'EOSQL'
   SELECT format('REASSIGN OWNED BY %I TO %I', :'old_owner', :'new_owner')
   \gexec
   EOSQL
   ```

   If `REASSIGN OWNED` fails because `${POSTGRES_USER}` owns the `vector` extension (superuser-owned extension), reassign only the tables, sequences, and non-extension functions in `public`:

   ```sql
   DO $$
   DECLARE r record;
   BEGIN
     FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user LOOP
       EXECUTE format('ALTER TABLE public.%I OWNER TO ledgerguard_migrator', r.tablename);
     END LOOP;
     FOR r IN SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' AND sequenceowner = current_user LOOP
       EXECUTE format('ALTER SEQUENCE public.%I OWNER TO ledgerguard_migrator', r.sequencename);
     END LOOP;
     FOR r IN
       SELECT p.oid::regprocedure AS sig
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
         AND NOT EXISTS (
           SELECT 1 FROM pg_depend d
           WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
         )
     LOOP
       EXECUTE format('ALTER FUNCTION %s OWNER TO ledgerguard_migrator', r.sig);
     END LOOP;
   END
   $$;
   ```

5. Start the updated stack (runs `ledger-migrate`, then `ledger-grants`, then `ledger` as `ledgerguard_app`):

   ```bash
   docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
   ```

6. Run the privilege check script to confirm everything is locked down:

   ```bash
   node scripts/test-ledger-db-privileges.mjs
   ```

If you do not need to keep local test data, recreating the volume (`down -v` followed by `up -d --wait`) is simpler.
