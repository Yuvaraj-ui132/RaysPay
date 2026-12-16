# Rayspay v1 Design

Status: draft for review. Rayspay is a **test-mode-only** payment platform with **fake money**. It never handles real card or bank data.

## 1. Goals and non-goals

Goals
- Show correct payment flows end to end: create, authorize, capture, fail, refund.
- Money is always correct: balanced double-entry, no double charge, no lost event.
- Anyone can run it with one command and watch payments move live.

Non-goals for v1
- Real money, real cards, real bank or UPI integration.
- End-user login, play-money wallets, daily rewards, public sign-up (possible v2).
- Multiple currencies, tax, payouts to real banks, Kafka.

## 2. Components

| Component | Tech | Responsibility |
|---|---|---|
| Ledger and Payments service (`services/ledger`) | Java 21, Spring Boot, PostgreSQL, Flyway | Public `/v1` API, payment state machine, double-entry ledger, idempotency, transactional outbox. Source of truth for money. |
| Event gateway (`services/gateway`) | Node 20, Express 5, MongoDB, Redis, BullMQ | Receives events from the ledger outbox, signs them, and delivers them to merchant webhook URLs with retries. Built on hookmend. |
| Simulator (`services/simulator`) | Node 20 | Plays the customer and the bank: runs scenarios and answers authorization requests. |
| Dashboard (`dashboard`) | React, Vite, Server-Sent Events | Live view of payments, ledger entries and webhook deliveries. |

LedgerGuard and hookmend are consumed as services at pinned released versions. Their code is not copied into this repo.

## 3. Money rules

- Amounts are integers in the smallest unit (paise), stored as BIGINT. No floats anywhere.
- One currency in v1: INR. The currency code is stored on every record so more can be added later.
- Every ledger transaction has at least two entries and the sum of debits equals the sum of credits. The database enforces this with a constraint or deferred check, not only application code.
- Ledger entries are append-only. Corrections are new reversing entries, never updates or deletes.
- A fake platform fee (for example 2 percent, rounded half up, in paise) is taken at capture.

## 4. Payment state machine

States: `created`, `authorized`, `captured`, `failed`, `refunded`.

Allowed transitions:
- created to authorized
- created to failed
- authorized to captured
- authorized to failed
- captured to refunded (full refund only in v1)

`failed` and `refunded` are terminal. Any other transition is rejected with 409 and logged. Every transition writes an audit row (who, when, from, to, reason) in the same database transaction as the state change.

Ledger effects
- authorized: no money moves (a hold record only).
- captured: debit customer funds clearing, credit merchant payable; then debit merchant payable and credit platform fees for the fee.
- refunded: exact reversal of the capture entries.

## 5. API (v1, ledger service)

All requests use HTTPS in production and a merchant API key.

- `POST /v1/payments` create (requires `Idempotency-Key`)
- `POST /v1/payments/{id}/capture` (requires `Idempotency-Key`)
- `POST /v1/payments/{id}/refunds` (requires `Idempotency-Key`)
- `GET /v1/payments/{id}` and `GET /v1/payments` (paginated, filter by status)
- Internal only: `POST /internal/processor-events` (simulator callbacks, HMAC signed)

Idempotency
- Scope: per merchant and key. Store the request hash and the stored response.
- Same key and same request: return the stored response, no new effect.
- Same key and different request: 422.
- Same key while the first request is still running: 409 and a retry hint.
- A unique database constraint decides races, not a read-then-write check.
- Keys expire after 24 hours.

Errors use one JSON shape: `code`, `message`, `requestId`. No stack traces or internal details.

## 6. Event flow

1. A state change and its event row are written in one database transaction (transactional outbox).
2. A relay inside the ledger service posts outbox events to the gateway. Delivery is at-least-once; every event has a stable `eventId`.
3. The gateway verifies the internal signature, deduplicates by `eventId`, signs the payload with the merchant's webhook secret (hookmend's existing signature over timestamp, event id and raw body), and delivers it with retries and backoff.
4. Merchants must treat webhooks as at-least-once and dedupe by `eventId`. This is documented.
5. Simulator callbacks into the ledger are signed with an HMAC secret and deduplicated by event id.

## 7. Simulator

- Scenarios: success, insufficient funds, bank timeout, duplicate request, late webhook, out-of-order webhook.
- Controls: payments per second, success and failure mix, and a fixed random seed so a failing run can be replayed exactly.
- It only ever uses fake test data and refuses any input that looks like a real card number.

## 8. Security rules

- Merchant API keys: prefix `rk_test_`, at least 32 random bytes, shown once, stored only as a hash, comparable in constant time, revocable.
- Test mode only. Reject and never log anything that looks like a real card number (Luhn check at the edge).
- Rate limits per API key and per IP. Request body size limits.
- Webhook URLs: HTTPS only in production, SSRF protection (reuse hookmend's blocked address ranges and DNS pinning).
- Secrets only from environment variables. No defaults in production, and startup fails if they are missing or weak.
- Logs: structured, with a request id, never including keys, secrets or full payloads.
- Least privilege: the service database user cannot drop tables; ledger tables have no update or delete grants for the app role.
- Dependencies pinned and scanned by Dependabot, CodeQL and secret scanning.

## 9. Testing proof

- Property check: after any sequence of operations, total debits equal total credits.
- Concurrency test: N parallel captures of one payment produce exactly one capture.
- Idempotency replay tests, including races.
- Chaos tests: gateway down, ledger restart mid-flow, duplicated and reordered webhooks. No event lost, none applied twice.
- Load test with k6. Only measured numbers are ever quoted in docs or on a resume.

## 10. Build order

1. Ledger core: schema, double-entry posting, invariants, tests.
2. Payments API and state machine with idempotency and the outbox.
3. Gateway integration: outbox relay to hookmend-based gateway, signed delivery to merchants.
4. Simulator with scenarios and seeds.
5. Dashboard with live updates.
6. One-command Docker Compose, docs, demo video, measured load numbers.

Each phase ends with green CI and a reviewed pull request before the next starts.
