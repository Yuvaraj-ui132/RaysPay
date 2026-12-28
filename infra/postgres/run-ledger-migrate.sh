#!/bin/sh
set -eu

# Runs LedgerGuard's pinned image with web server, outbox relay, scheduling, Kafka,
# and AI disabled so Flyway migrates and Hibernate validates the schema as
# ledgerguard_migrator, then terminates the JVM once Spring Boot finishes startup.
# (In v1.0.2 a lingering scheduler executor thread keeps the non-web JVM alive.)

LOG_FILE="$(mktemp)"
cleanup() {
  rm -f "${LOG_FILE}"
}
trap cleanup EXIT

java -jar /app/app.jar >"${LOG_FILE}" 2>&1 &
JAVA_PID=$!

# Stream logs to stdout in the background for diagnostics.
tail -n +1 -f "${LOG_FILE}" &
TAIL_PID=$!

stop_tail() {
  kill "${TAIL_PID}" 2>/dev/null || true
  wait "${TAIL_PID}" 2>/dev/null || true
}

DEADLINE=$(( $(date +%s) + ${LEDGER_MIGRATE_TIMEOUT_SECONDS:-120} ))
while kill -0 "${JAVA_PID}" 2>/dev/null; do
  if grep -q "Started LedgerGuardApplication" "${LOG_FILE}" 2>/dev/null; then
    kill -TERM "${JAVA_PID}" 2>/dev/null || true
    # Wait up to 15s for graceful shutdown before forcing exit.
    STOP_DEADLINE=$(( $(date +%s) + 15 ))
    while kill -0 "${JAVA_PID}" 2>/dev/null; do
      if [ "$(date +%s)" -ge "${STOP_DEADLINE}" ]; then
        kill -KILL "${JAVA_PID}" 2>/dev/null || true
        break
      fi
      sleep 0.2
    done
    wait "${JAVA_PID}" 2>/dev/null || true
    stop_tail
    echo "ledger-migrate: Flyway migrations and schema validation completed."
    exit 0
  fi

  if [ "$(date +%s)" -ge "${DEADLINE}" ]; then
    kill -TERM "${JAVA_PID}" 2>/dev/null || true
    wait "${JAVA_PID}" 2>/dev/null || true
    stop_tail
    echo "ledger-migrate: timed out waiting for migrations to finish." >&2
    exit 1
  fi
  sleep 0.2
done

# JVM exited before reporting startup complete — preserve its exit status (fail closed).
set +e
wait "${JAVA_PID}"
EXIT_CODE=$?
set -e
sleep 0.3
stop_tail
if [ "${EXIT_CODE}" -eq 0 ]; then
  if grep -q "Started LedgerGuardApplication" "${LOG_FILE}" 2>/dev/null; then
    exit 0
  fi
  echo "ledger-migrate: JVM exited 0 without confirming startup." >&2
  exit 1
fi
exit "${EXIT_CODE}"
