#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENV_FILE="${ROOT_DIR}/.env"

gen_hex_32() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  elif command -v node >/dev/null 2>&1; then
    node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
  else
    od -An -tx1 -N32 /dev/urandom | tr -d ' \n'
  fi
}

gen_hex_24() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 24
  elif command -v node >/dev/null 2>&1; then
    node -e "process.stdout.write(require('node:crypto').randomBytes(24).toString('hex'))"
  else
    od -An -tx1 -N24 /dev/urandom | tr -d ' \n'
  fi
}

jwt_secret="$(gen_hex_32)"
audit_secret="$(gen_hex_32)"
while [ "${audit_secret}" = "${jwt_secret}" ]; do
  audit_secret="$(gen_hex_32)"
done
db_password="$(gen_hex_24)"
ledger_migrator_password="$(gen_hex_24)"
ledger_app_password="$(gen_hex_24)"
while [ "${ledger_app_password}" = "${ledger_migrator_password}" ]; do
  ledger_app_password="$(gen_hex_24)"
done
payments_db_password="$(gen_hex_24)"
payments_admin_token="$(gen_hex_32)"
payments_processor_secret="$(gen_hex_32)"
while [ "${payments_processor_secret}" = "${jwt_secret}" ] || [ "${payments_processor_secret}" = "${audit_secret}" ]; do
  payments_processor_secret="$(gen_hex_32)"
done
simulator_shared_secret="$(gen_hex_32)"
while [ "${simulator_shared_secret}" = "${jwt_secret}" ] || [ "${simulator_shared_secret}" = "${audit_secret}" ] || [ "${simulator_shared_secret}" = "${payments_processor_secret}" ]; do
  simulator_shared_secret="$(gen_hex_32)"
done
checkout_internal_secret="$(gen_hex_32)"
while [ "${checkout_internal_secret}" = "${jwt_secret}" ] || [ "${checkout_internal_secret}" = "${audit_secret}" ] || [ "${checkout_internal_secret}" = "${payments_processor_secret}" ] || [ "${checkout_internal_secret}" = "${simulator_shared_secret}" ]; do
  checkout_internal_secret="$(gen_hex_32)"
done
hookmend_admin_token="$(gen_hex_32)"
outgoing_signing_secret="$(gen_hex_32)"
rayspay_ingest_secret="$(gen_hex_32)"

umask 077
cat > "${ENV_FILE}" <<EOF
RAYSPAY_MODE=test
NODE_ENV=development

LEDGER_PORT=8081
LEDGER_BASE_URL=http://127.0.0.1:8081
POSTGRES_DB=rayspay_ledger_test
POSTGRES_USER=rayspay_ledger
POSTGRES_PASSWORD=${db_password}
LEDGER_MIGRATOR_USER=ledgerguard_migrator
LEDGER_MIGRATOR_PASSWORD=${ledger_migrator_password}
LEDGER_APP_USER=ledgerguard_app
LEDGER_APP_PASSWORD=${ledger_app_password}

JWT_SECRET=${jwt_secret}
AUDIT_HMAC_SECRET=${audit_secret}
LEDGERGUARD_SECURITY_JWT_ISSUER=ledgerguard

PAYMENTS_PORT=8080
PAYMENTS_DB=rayspay_payments_test
PAYMENTS_DB_USER=rayspay_payments
PAYMENTS_DB_PASSWORD=${payments_db_password}
PAYMENTS_ADMIN_TOKEN=${payments_admin_token}
PAYMENTS_PROCESSOR_SECRET=${payments_processor_secret}
LEDGER_JWT_ISSUER=ledgerguard

SIMULATOR_SHARED_SECRET=${simulator_shared_secret}
SIMULATOR_SEED=rayspay-default-seed

CHECKOUT_PORT=3002
CHECKOUT_BASE_URL=http://127.0.0.1:3002
CHECKOUT_INTERNAL_SECRET=${checkout_internal_secret}

HOOKMEND_ADMIN_TOKEN=${hookmend_admin_token}
OUTGOING_SIGNING_SECRET=${outgoing_signing_secret}
RAYSPAY_INGEST_SECRET=${rayspay_ingest_secret}
MERCHANT_RECEIVER_PORT=4001
EOF

chmod 600 "${ENV_FILE}"
echo "Generated ${ENV_FILE} with fresh random development secrets."
