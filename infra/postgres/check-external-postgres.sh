#!/usr/bin/env bash
set -euo pipefail

# Preflight check for external PostgreSQL databases (LedgerGuard + Rays Payments).
# Verifies connectivity, TLS (when sslmode=verify-full), and pgvector presence.
# Never prints passwords or connection strings.

: "${LEDGER_DB_HOST:?LEDGER_DB_HOST must be set}"
: "${POSTGRES_DB:?POSTGRES_DB must be set}"
: "${LEDGER_MIGRATOR_USER:?LEDGER_MIGRATOR_USER must be set}"
: "${LEDGER_MIGRATOR_PASSWORD:?LEDGER_MIGRATOR_PASSWORD must be set}"
: "${PAYMENTS_DB_HOST:?PAYMENTS_DB_HOST must be set}"
: "${PAYMENTS_DB:?PAYMENTS_DB must be set}"
: "${PAYMENTS_DB_USER:?PAYMENTS_DB_USER must be set}"
: "${PAYMENTS_DB_PASSWORD:?PAYMENTS_DB_PASSWORD must be set}"

LEDGER_DB_PORT="${LEDGER_DB_PORT:-5432}"
LEDGER_DB_SSLMODE="${LEDGER_DB_SSLMODE:-verify-full}"
PAYMENTS_DB_PORT="${PAYMENTS_DB_PORT:-5432}"
PAYMENTS_DB_SSLMODE="${PAYMENTS_DB_SSLMODE:-verify-full}"

trap 'unset PGPASSWORD PGSSLROOTCERT' EXIT

# 1. Check LedgerGuard database & pgvector extension
export PGSSLMODE="${LEDGER_DB_SSLMODE}"
if [ -n "${LEDGER_DB_SSLROOTCERT:-}" ]; then
  export PGSSLROOTCERT="${LEDGER_DB_SSLROOTCERT}"
else
  case "${LEDGER_DB_SSLMODE}" in
    verify-full|verify-ca) export PGSSLROOTCERT="system" ;;
    *) unset PGSSLROOTCERT ;;
  esac
fi
export PGPASSWORD="${LEDGER_MIGRATOR_PASSWORD}"

if ! ledger_check="$(psql -v ON_ERROR_STOP=1 --host "${LEDGER_DB_HOST}" --port "${LEDGER_DB_PORT}" \
  --username "${LEDGER_MIGRATOR_USER}" --dbname "${POSTGRES_DB}" -t -A -c \
  "SELECT COALESCE((SELECT '1' FROM pg_extension WHERE extname = 'vector'), '0'), COALESCE((SELECT ssl::text FROM pg_stat_ssl WHERE pid = pg_backend_pid()), 'f')")"; then
  echo "ERROR: Cannot connect to external LedgerGuard PostgreSQL database (check host, port, credentials, and TLS certificate)." >&2
  exit 1
fi
IFS='|' read -r has_vector ledger_ssl <<< "${ledger_check}"

if [ "${LEDGER_DB_SSLMODE}" = "verify-full" ]; then
  case "${ledger_ssl}" in
    t|true) ;;
    *)
      echo "ERROR: LedgerGuard PostgreSQL connection did not negotiate TLS with sslmode=verify-full." >&2
      exit 1
      ;;
  esac
fi
if [ "${has_vector}" != "1" ]; then
  echo "ERROR: pgvector extension ('vector') is not installed in LedgerGuard database '${POSTGRES_DB}'. Run infra/postgres/prepare-external-postgres.sh or enable pgvector first." >&2
  exit 1
fi
echo "OK: LedgerGuard PostgreSQL reachable (pgvector=yes, tls=${ledger_ssl})."

# 2. Check Payments database
export PGSSLMODE="${PAYMENTS_DB_SSLMODE}"
if [ -n "${PAYMENTS_DB_SSLROOTCERT:-}" ]; then
  export PGSSLROOTCERT="${PAYMENTS_DB_SSLROOTCERT}"
else
  case "${PAYMENTS_DB_SSLMODE}" in
    verify-full|verify-ca) export PGSSLROOTCERT="system" ;;
    *) unset PGSSLROOTCERT ;;
  esac
fi
export PGPASSWORD="${PAYMENTS_DB_PASSWORD}"

if ! payments_ssl="$(psql -v ON_ERROR_STOP=1 --host "${PAYMENTS_DB_HOST}" --port "${PAYMENTS_DB_PORT}" \
  --username "${PAYMENTS_DB_USER}" --dbname "${PAYMENTS_DB}" -t -A -c \
  "SELECT COALESCE((SELECT ssl::text FROM pg_stat_ssl WHERE pid = pg_backend_pid()), 'f')")"; then
  echo "ERROR: Cannot connect to external Payments PostgreSQL database (check host, port, credentials, and TLS certificate)." >&2
  exit 1
fi
if [ "${PAYMENTS_DB_SSLMODE}" = "verify-full" ]; then
  case "${payments_ssl}" in
    t|true) ;;
    *)
      echo "ERROR: Payments PostgreSQL connection did not negotiate TLS with sslmode=verify-full." >&2
      exit 1
      ;;
  esac
fi
echo "OK: Payments PostgreSQL reachable (tls=${payments_ssl})."
