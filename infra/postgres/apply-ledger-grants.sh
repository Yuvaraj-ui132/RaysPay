#!/usr/bin/env bash
set -euo pipefail

: "${POSTGRES_DB:?POSTGRES_DB must be set}"
: "${LEDGER_MIGRATOR_USER:?LEDGER_MIGRATOR_USER must be set}"
: "${LEDGER_MIGRATOR_PASSWORD:?LEDGER_MIGRATOR_PASSWORD must be set}"
: "${LEDGER_APP_USER:?LEDGER_APP_USER must be set}"

PGHOST="${PGHOST:-postgres}"
PGPORT="${PGPORT:-5432}"
# When no custom CA file is given with verify-full/verify-ca, explicitly select
# the OS trust store instead of libpq's default ~/.postgresql/root.crt path.
if [ -z "${PGSSLROOTCERT:-}" ]; then
  case "${PGSSLMODE:-}" in
    verify-full|verify-ca) export PGSSLROOTCERT="system" ;;
    *) unset PGSSLROOTCERT ;;
  esac
fi

export PGPASSWORD="${LEDGER_MIGRATOR_PASSWORD}"
trap 'unset PGPASSWORD' EXIT

psql -v ON_ERROR_STOP=1 \
  --host "${PGHOST}" \
  --port "${PGPORT}" \
  --username "${LEDGER_MIGRATOR_USER}" \
  --dbname "${POSTGRES_DB}" \
  -v migrator_user="${LEDGER_MIGRATOR_USER}" \
  -v app_user="${LEDGER_APP_USER}" <<'EOSQL'
-- Fail closed if the target app role is missing or elevated.
SELECT set_config('rayspay.app_user', :'app_user', false);
DO $$
DECLARE
  v_app text := current_setting('rayspay.app_user');
  v_super boolean;
  v_createdb boolean;
  v_createrole boolean;
  v_bypassrls boolean;
BEGIN
  SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
    INTO v_super, v_createdb, v_createrole, v_bypassrls
  FROM pg_roles
  WHERE rolname = v_app;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'LedgerGuard app role % does not exist', v_app;
  END IF;
  IF v_super OR v_createdb OR v_createrole OR v_bypassrls THEN
    RAISE EXCEPTION 'LedgerGuard app role % must not have superuser/createdb/createrole/bypassrls', v_app;
  END IF;
END
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SELECT format('REVOKE CREATE ON SCHEMA public FROM %I', :'app_user')
\gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_user')
\gexec

-- Reset all table/sequence privileges in public before applying the exact allowlist.
SELECT format('REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM PUBLIC, %I', :'app_user')
\gexec
SELECT format('REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, %I', :'app_user')
\gexec

SELECT format(
  'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, %I',
  :'migrator_user',
  :'app_user'
)
\gexec
SELECT format(
  'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, %I',
  :'migrator_user',
  :'app_user'
)
\gexec

-- Read-only Flyway metadata table.
SELECT format('GRANT SELECT ON TABLE public.flyway_schema_history TO %I', :'app_user')
\gexec

-- Append-only tables (no UPDATE, no DELETE).
SELECT format(
  'GRANT SELECT, INSERT ON TABLE
     public.journal_postings,
     public.audit_chain_events,
     public.processed_inbox_events
   TO %I',
  :'app_user'
)
\gexec

-- Mutable workflow/state tables (no DELETE).
-- Note: break_triage_proposals requires UPDATE on ledgerguard:v1.0.2 because Hibernate
-- issues a dirty-check UPDATE during flush in TriageService.triageBreak().
SELECT format(
  'GRANT SELECT, INSERT, UPDATE ON TABLE
     public.accounts,
     public.journal_entries,
     public.journal_reversal_requests,
     public.idempotency_keys,
     public.outbox_events,
     public.settlement_batches,
     public.settlement_items,
     public.reconciliation_breaks,
     public.break_triage_proposals,
     public.adjustment_approvals
   TO %I',
  :'app_user'
)
\gexec

-- Break memory supports upsert (INSERT ... ON CONFLICT DO UPDATE) and
-- DELETE when an approved adjustment journal is reversed (ApprovalService.onJournalReversed).
SELECT format(
  'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.resolved_break_memories TO %I',
  :'app_user'
)
\gexec

-- Sequences needed for inserts.
SELECT format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', :'app_user')
\gexec
EOSQL
