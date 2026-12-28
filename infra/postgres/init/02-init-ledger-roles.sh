#!/usr/bin/env bash
set -euo pipefail

: "${POSTGRES_DB:?POSTGRES_DB must be set}"
: "${POSTGRES_USER:?POSTGRES_USER must be set}"
: "${PAYMENTS_DB_USER:?PAYMENTS_DB_USER must be set}"
: "${LEDGER_MIGRATOR_USER:?LEDGER_MIGRATOR_USER must be set}"
: "${LEDGER_MIGRATOR_PASSWORD:?LEDGER_MIGRATOR_PASSWORD must be set}"
: "${LEDGER_APP_USER:?LEDGER_APP_USER must be set}"
: "${LEDGER_APP_PASSWORD:?LEDGER_APP_PASSWORD must be set}"

if [ "${LEDGER_MIGRATOR_USER}" = "${LEDGER_APP_USER}" ]; then
  echo "LEDGER_MIGRATOR_USER and LEDGER_APP_USER must be distinct" >&2
  exit 1
fi
if [ "${LEDGER_MIGRATOR_USER}" = "${POSTGRES_USER}" ] || [ "${LEDGER_APP_USER}" = "${POSTGRES_USER}" ]; then
  echo "LedgerGuard roles must be distinct from POSTGRES_USER" >&2
  exit 1
fi
if [ "${LEDGER_MIGRATOR_USER}" = "${PAYMENTS_DB_USER}" ] || [ "${LEDGER_APP_USER}" = "${PAYMENTS_DB_USER}" ]; then
  echo "LedgerGuard roles must be distinct from PAYMENTS_DB_USER" >&2
  exit 1
fi

psql -v ON_ERROR_STOP=1 --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}" \
  -v ledger_db="${POSTGRES_DB}" \
  -v migrator_user="${LEDGER_MIGRATOR_USER}" \
  -v migrator_password="${LEDGER_MIGRATOR_PASSWORD}" \
  -v app_user="${LEDGER_APP_USER}" \
  -v app_password="${LEDGER_APP_PASSWORD}" <<'EOSQL'
CREATE EXTENSION IF NOT EXISTS vector;

SELECT format(
  'CREATE ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT',
  :'migrator_user',
  :'migrator_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'migrator_user')
\gexec

SELECT format(
  'ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT',
  :'migrator_user',
  :'migrator_password'
)
\gexec

SELECT format(
  'CREATE ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT',
  :'app_user',
  :'app_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user')
\gexec

SELECT format(
  'ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT',
  :'app_user',
  :'app_password'
)
\gexec

SELECT format('ALTER DATABASE %I OWNER TO %I', :'ledger_db', :'migrator_user')
\gexec

SELECT format('ALTER SCHEMA public OWNER TO %I', :'migrator_user')
\gexec

SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'ledger_db')
\gexec

SELECT format('GRANT CONNECT ON DATABASE %I TO %I, %I', :'ledger_db', :'migrator_user', :'app_user')
\gexec

REVOKE ALL ON SCHEMA public FROM PUBLIC;

SELECT format('GRANT USAGE, CREATE ON SCHEMA public TO %I', :'migrator_user')
\gexec

SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_user')
\gexec
EOSQL
