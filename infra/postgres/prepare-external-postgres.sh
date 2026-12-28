#!/usr/bin/env bash
set -euo pipefail

# Idempotent setup for an external PostgreSQL 16 server (payments + LedgerGuard).
# Creates (or updates) three least-privilege roles and two databases:
#   - PAYMENTS_DB       owned by PAYMENTS_DB_USER
#   - POSTGRES_DB       owned by LEDGER_MIGRATOR_USER (with pgvector extension)
#   - LEDGER_APP_USER   non-owner runtime role (grants applied by ledger-grants)
#
# Never prints passwords or connection strings.
# Uses PGSSLROOTCERT=system when PGSSLMODE is verify-full/verify-ca and no custom
# CA file is set (run with rayspay-psql-client:pg16 so ca-certificates is present).

: "${PGHOST:?PGHOST must be set}"
: "${PGADMIN_USER:?PGADMIN_USER must be set}"
: "${PGADMIN_PASSWORD:?PGADMIN_PASSWORD must be set}"
: "${POSTGRES_DB:?POSTGRES_DB must be set}"
: "${PAYMENTS_DB:?PAYMENTS_DB must be set}"
: "${PAYMENTS_DB_USER:?PAYMENTS_DB_USER must be set}"
: "${PAYMENTS_DB_PASSWORD:?PAYMENTS_DB_PASSWORD must be set}"
: "${LEDGER_MIGRATOR_USER:?LEDGER_MIGRATOR_USER must be set}"
: "${LEDGER_MIGRATOR_PASSWORD:?LEDGER_MIGRATOR_PASSWORD must be set}"
: "${LEDGER_APP_USER:?LEDGER_APP_USER must be set}"
: "${LEDGER_APP_PASSWORD:?LEDGER_APP_PASSWORD must be set}"

PGPORT="${PGPORT:-5432}"
PGADMIN_DB="${PGADMIN_DB:-postgres}"
export PGSSLMODE="${PGSSLMODE:-verify-full}"
if [ -z "${PGSSLROOTCERT:-}" ]; then
  case "${PGSSLMODE}" in
    verify-full|verify-ca) export PGSSLROOTCERT="system" ;;
    *) unset PGSSLROOTCERT ;;
  esac
fi

if [ "${POSTGRES_DB}" = "${PAYMENTS_DB}" ]; then
  echo "ERROR: POSTGRES_DB and PAYMENTS_DB must be distinct databases." >&2
  exit 1
fi
if [ "${LEDGER_MIGRATOR_USER}" = "${LEDGER_APP_USER}" ]; then
  echo "ERROR: LEDGER_MIGRATOR_USER and LEDGER_APP_USER must be distinct roles." >&2
  exit 1
fi
for role in "${PAYMENTS_DB_USER}" "${LEDGER_MIGRATOR_USER}" "${LEDGER_APP_USER}"; do
  if [ "${role}" = "${PGADMIN_USER}" ]; then
    echo "ERROR: Application/migrator roles must be distinct from PGADMIN_USER." >&2
    exit 1
  fi
done
if [ "${PAYMENTS_DB_USER}" = "${LEDGER_MIGRATOR_USER}" ] || [ "${PAYMENTS_DB_USER}" = "${LEDGER_APP_USER}" ]; then
  echo "ERROR: PAYMENTS_DB_USER must be distinct from LedgerGuard roles." >&2
  exit 1
fi

export PGPASSWORD="${PGADMIN_PASSWORD}"
trap 'unset PGPASSWORD' EXIT

run_psql() {
  local db="$1"
  shift
  psql -v ON_ERROR_STOP=1 --host "${PGHOST}" --port "${PGPORT}" --username "${PGADMIN_USER}" --dbname "${db}" "$@"
}

echo "Checking admin role capabilities..."
admin_caps="$(run_psql "${PGADMIN_DB}" -t -A -c \
  "SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user")"
IFS='|' read -r is_super has_createdb has_createrole <<< "${admin_caps}"

if [ "${is_super}" != "t" ]; then
  if [ "${has_createdb}" != "t" ] || [ "${has_createrole}" != "t" ]; then
    echo "ERROR: PGADMIN_USER must be superuser or have both CREATEDB and CREATEROLE privileges." >&2
    exit 1
  fi
  echo "Admin role is non-superuser with CREATEDB and CREATEROLE."
else
  echo "Admin role is superuser."
fi

echo "Checking pgvector availability..."
has_vector_pkg="$(run_psql "${PGADMIN_DB}" -t -A -c \
  "SELECT COUNT(*) FROM pg_available_extensions WHERE name = 'vector'")"
if [ "${has_vector_pkg}" != "1" ]; then
  echo "ERROR: pgvector extension ('vector') is not available on this PostgreSQL server. Install pgvector before running Rayspay." >&2
  exit 1
fi

echo "Ensuring least-privilege roles exist..."
run_psql "${PGADMIN_DB}" \
  -v payments_user="${PAYMENTS_DB_USER}" \
  -v payments_password="${PAYMENTS_DB_PASSWORD}" \
  -v migrator_user="${LEDGER_MIGRATOR_USER}" \
  -v migrator_password="${LEDGER_MIGRATOR_PASSWORD}" \
  -v app_user="${LEDGER_APP_USER}" \
  -v app_password="${LEDGER_APP_PASSWORD}" <<'EOSQL'
-- Omit SUPERUSER/CREATEDB/CREATEROLE attributes on ALTER ROLE: PostgreSQL 16
-- requires superuser even when re-specifying NOSUPERUSER on an existing role.
SELECT format('CREATE ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT', :'payments_user', :'payments_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'payments_user')
\gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'payments_user', :'payments_password')
\gexec

SELECT format('CREATE ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT', :'migrator_user', :'migrator_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'migrator_user')
\gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'migrator_user', :'migrator_password')
\gexec

SELECT format('CREATE ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT', :'app_user', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user')
\gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'app_user', :'app_password')
\gexec
EOSQL

# Fail closed if any pre-existing role has elevated privileges.
for role in "${PAYMENTS_DB_USER}" "${LEDGER_MIGRATOR_USER}" "${LEDGER_APP_USER}"; do
  flags="$(run_psql "${PGADMIN_DB}" -t -A -c \
    "SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit FROM pg_roles WHERE rolname = '${role}'")"
  if [ "${flags}" != "f|f|f|f|f" ]; then
    echo "ERROR: Role '${role}' has unexpected elevated flags (${flags}); expected f|f|f|f|f." >&2
    exit 1
  fi
done

# On PostgreSQL 16, a non-superuser CREATEROLE admin must temporarily hold
# membership in target roles to assign database/schema ownership to them.
granted_payments_member=0
granted_migrator_member=0
if [ "${is_super}" != "t" ]; then
  run_psql "${PGADMIN_DB}" -v r="${PAYMENTS_DB_USER}" <<'EOSQL'
SELECT format('GRANT %I TO %I', :'r', current_user)
\gexec
EOSQL
  granted_payments_member=1
  run_psql "${PGADMIN_DB}" -v r="${LEDGER_MIGRATOR_USER}" <<'EOSQL'
SELECT format('GRANT %I TO %I', :'r', current_user)
\gexec
EOSQL
  granted_migrator_member=1
fi

cleanup_memberships() {
  if [ "${granted_payments_member}" = "1" ]; then
    run_psql "${PGADMIN_DB}" -v r="${PAYMENTS_DB_USER}" >/dev/null 2>&1 <<'EOSQL' || true
SELECT format('REVOKE %I FROM %I', :'r', current_user)
\gexec
EOSQL
  fi
  if [ "${granted_migrator_member}" = "1" ]; then
    run_psql "${PGADMIN_DB}" -v r="${LEDGER_MIGRATOR_USER}" >/dev/null 2>&1 <<'EOSQL' || true
SELECT format('REVOKE %I FROM %I', :'r', current_user)
\gexec
EOSQL
  fi
  unset PGPASSWORD
}
trap cleanup_memberships EXIT

echo "Ensuring databases exist..."
run_psql "${PGADMIN_DB}" \
  -v payments_db="${PAYMENTS_DB}" \
  -v payments_user="${PAYMENTS_DB_USER}" \
  -v ledger_db="${POSTGRES_DB}" \
  -v migrator_user="${LEDGER_MIGRATOR_USER}" <<'EOSQL'
SELECT format('CREATE DATABASE %I OWNER %I', :'payments_db', :'payments_user')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'payments_db')
\gexec

SELECT format('CREATE DATABASE %I OWNER %I', :'ledger_db', :'migrator_user')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'ledger_db')
\gexec
EOSQL

echo "Ensuring pgvector extension and schema ownership in LedgerGuard database..."
ext_present="$(run_psql "${POSTGRES_DB}" -t -A -c \
  "SELECT COUNT(*) FROM pg_extension WHERE extname = 'vector'")"
if [ "${ext_present}" != "1" ]; then
  if ! run_psql "${POSTGRES_DB}" -c "CREATE EXTENSION IF NOT EXISTS vector;"; then
    echo "ERROR: Could not create pgvector extension ('vector') in ${POSTGRES_DB}. On non-superuser admin accounts, enable/allowlist 'vector' using the provider console or superuser first, then re-run this script." >&2
    exit 1
  fi
fi

run_psql "${POSTGRES_DB}" \
  -v ledger_db="${POSTGRES_DB}" \
  -v migrator_user="${LEDGER_MIGRATOR_USER}" \
  -v app_user="${LEDGER_APP_USER}" <<'EOSQL'
SELECT format('ALTER DATABASE %I OWNER TO %I', :'ledger_db', :'migrator_user')
WHERE (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = :'ledger_db') <> :'migrator_user'
\gexec
-- On PostgreSQL 15+, public is owned by pg_database_owner (already grants full
-- control to the database owner). Set role to migrator_user so non-superuser
-- CREATEROLE admins can lock down database and public schema privileges cleanly.
SELECT format('SET ROLE %I', :'migrator_user')
\gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'ledger_db')
\gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I, %I', :'ledger_db', :'migrator_user', :'app_user')
\gexec
SELECT format('ALTER SCHEMA public OWNER TO %I', :'migrator_user')
WHERE (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'public')
      NOT IN (:'migrator_user', 'pg_database_owner')
\gexec
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SELECT format('GRANT USAGE, CREATE ON SCHEMA public TO %I', :'migrator_user')
\gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_user')
\gexec
RESET ROLE;
EOSQL

echo "Restricting PUBLIC access on payments database..."
run_psql "${PAYMENTS_DB}" \
  -v payments_db="${PAYMENTS_DB}" \
  -v payments_user="${PAYMENTS_DB_USER}" <<'EOSQL'
SELECT format('ALTER DATABASE %I OWNER TO %I', :'payments_db', :'payments_user')
WHERE (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = :'payments_db') <> :'payments_user'
\gexec
SELECT format('SET ROLE %I', :'payments_user')
\gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'payments_db')
\gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'payments_db', :'payments_user')
\gexec
SELECT format('ALTER SCHEMA public OWNER TO %I', :'payments_user')
WHERE (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'public')
      NOT IN (:'payments_user', 'pg_database_owner')
\gexec
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SELECT format('GRANT USAGE, CREATE ON SCHEMA public TO %I', :'payments_user')
\gexec
RESET ROLE;
EOSQL

echo "OK: external PostgreSQL prepared (two databases, pgvector installed, least-privilege roles configured)."
