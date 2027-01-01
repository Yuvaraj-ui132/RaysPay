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
gen_base64_32() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 32 | tr -d '\n'
  elif command -v node >/dev/null 2>&1; then
    node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64'))"
  else
    head -c 32 /dev/urandom | base64 | tr -d '\n'
  fi
}

is_valid_base64_32() {
  local val="$1"
  [ -n "${val}" ] || return 1
  if command -v node >/dev/null 2>&1; then
    node -e "const b=Buffer.from(process.argv[1],'base64'); process.exit(b.length===32 ? 0 : 1);" "${val}"
    return $?
  fi
  local len
  len="$(printf '%s' "${val}" | base64 -d 2>/dev/null | wc -c | tr -d ' ')"
  [ "${len}" = "32" ]
}

existing_outgoing_secrets_key=""
if [ -f "${ENV_FILE}" ]; then
  existing_outgoing_secrets_key="$(grep -E '^OUTGOING_SECRETS_KEY=' "${ENV_FILE}" | head -n 1 | cut -d= -f2- || true)"
fi
if [ -n "${existing_outgoing_secrets_key}" ] && is_valid_base64_32 "${existing_outgoing_secrets_key}"; then
  outgoing_secrets_key="${existing_outgoing_secrets_key}"
  preserved_outgoing_secrets_key=1
else
  outgoing_secrets_key="$(gen_base64_32)"
  preserved_outgoing_secrets_key=0
fi

hookmend_admin_token="$(gen_hex_32)"
outgoing_signing_secret="$(gen_hex_32)"
rayspay_ingest_secret="$(gen_hex_32)"
receiver_admin_token="$(gen_hex_32)"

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
PAYMENTS_AUTH_SIGNUP_ENABLED=true
# Safe only while port 8080 stays private (bound to 127.0.0.1 / internal network).
PAYMENTS_TRUST_PROXY_HOPS=1
LEDGER_JWT_ISSUER=ledgerguard

SIMULATOR_SHARED_SECRET=${simulator_shared_secret}
SIMULATOR_SEED=rayspay-default-seed

CHECKOUT_PORT=3002
CHECKOUT_BASE_URL=http://127.0.0.1:3002
CHECKOUT_INTERNAL_SECRET=${checkout_internal_secret}

HOOKMEND_ADMIN_TOKEN=${hookmend_admin_token}
OUTGOING_SIGNING_SECRET=${outgoing_signing_secret}
# Required by Hookmend to encrypt per-merchant outgoing signing secrets (AES-256-GCM).
# Losing or changing this key breaks decryption of secrets already stored in MongoDB.
OUTGOING_SECRETS_KEY=${outgoing_secrets_key}
RAYSPAY_INGEST_SECRET=${rayspay_ingest_secret}
RECEIVER_ADMIN_TOKEN=${receiver_admin_token}
MERCHANT_RECEIVER_PORT=4001
EOF

chmod 600 "${ENV_FILE}"
echo "Generated ${ENV_FILE} with fresh random development secrets."
if [ "${preserved_outgoing_secrets_key}" = "1" ]; then
  echo "Preserved existing OUTGOING_SECRETS_KEY from ${ENV_FILE} (required for existing Hookmend MongoDB volumes)."
else
  echo "WARNING: Generated a new OUTGOING_SECRETS_KEY. If you have an existing Hookmend MongoDB volume with stored outgoing secrets, run 'docker compose --env-file .env -f infra/docker-compose.yml down -v' first."
fi
