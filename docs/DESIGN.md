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
| Ledger service (`services/ledger`) | LedgerGuard v1.0.1 (`ghcr.io/yuvaraj-ui132/ledgerguard:v1.0.1`), Java 21, Spring Boot, PostgreSQL | Unchanged double-entry ledger core. Source of truth for accounts, balanced journals, and reversals via REST API. |
| Payments service (`services/payments`) | Java 21, Spring Boot, PostgreSQL, Flyway | Public `/v1` API, merchant API keys, payment state machine, idempotency, and its own transactional outbox. Calls LedgerGuard's REST API and stores `journalEntryId` for every capture and refund. |
| Event gateway (`services/gateway`) | Node 20, Express 5, MongoDB, Redis, BullMQ | Receives events from the payments service outbox, signs them, and delivers them to merchant webhook URLs with retries. Built on hookmend. |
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
- captured: one 3-leg `PAYMENT` journal posted via LedgerGuard (`POST /api/v1/journals`) with deterministic `Idempotency-Key` and `referenceId` set to `capture:<paymentId>`: `DEBIT` customer clearing (`ASSET`) for the gross amount, `CREDIT` merchant payable (`LIABILITY`) for the net amount, and `CREDIT` platform fees (`REVENUE`) for the fee (omitted when fee is `0`, yielding a 2-leg journal). LedgerGuard allows `DEBIT` only on `ASSET` and `CREDIT` only on `LIABILITY` or `REVENUE` for `PAYMENT` journals. The payments service stores the returned `journalEntryId` for every capture because LedgerGuard has no lookup by payment reference.
- refunded: exact reversal of the capture journal via LedgerGuard's two-step reversal flow (request with reason `refund:<paymentId>`, then approval with deterministic `Idempotency-Key` `refund:<paymentId>` by a different identity than both the requester and the original journal's creator; amounts above `500000` paise require `SENIOR_CHECKER`). The payments service uses two separate service identities—`rayspay-payments` for posting and requesting, and `rayspay-sandbox-approver` for automatic sandbox approval—and stores the returned reversal `journalEntryId`. This automatic approval is a sandbox simplification, not real four-eyes control.

Deterministic LedgerGuard account codes:
- Global customer clearing (`ASSET`): `RAYSPAY-CLEARING`
- Global platform fees (`REVENUE`): `RAYSPAY-FEES`
- Per-merchant payable (`LIABILITY`): `RAYSPAY-MERCHANT-<merchantId>`

## 5. API (v1, payments service)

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
2. A relay inside the payments service (`OutboxRelay`) claims `PENDING` rows with `FOR UPDATE SKIP LOCKED` and posts them to `hookmend` `v1.0.0` (`POST /ingest/m-<merchantId>`, slug format chosen to fit hookmend's 41-char limit) signed with `x-gateway-timestamp` (epoch milliseconds), `x-gateway-delivery-id` (outbox row UUID, no dots), and `x-gateway-signature: sha256=<hex>`. Delivery is at-least-once; every event carries `eventId`, `paymentId`, and `occurredAt`.
3. `hookmend` verifies the ingest signature, deduplicates by `eventId`, signs the payload with the global `OUTGOING_SIGNING_SECRET` (`HMAC-SHA256("<timestampMs>.<eventId>.<rawBody>")`), and delivers it to the merchant's registered `downstreamUrl` with retries and backoff (see [docs/WEBHOOKS.md](./WEBHOOKS.md)).
4. Merchants must treat webhooks as at-least-once, expect out-of-order delivery during retries, and dedupe by `eventId`.
5. Simulator callbacks into the payments service (`POST /internal/processor-events`) are signed with `HMAC-SHA256("<timestamp>.<eventId>.<rawBody>")` using `PAYMENTS_PROCESSOR_SECRET` (headers `X-Rayspay-Timestamp`, `X-Rayspay-Signature`, ±5 minute window, verified on raw bytes before parsing) and deduplicated by `eventId`. Events for payments no longer in `created` are recorded and answered `200 {"result":"ignored"}`.
6. LedgerGuard's own outbox stays off (in-memory transport, no Kafka); the payments service's outbox feeds `hookmend`.

## 7. Simulator

- Scenarios: `success`, `insufficient_funds`, `bank_timeout`, `late_callback`, `duplicate_callback`, `out_of_order`, and seeded `random` (pure function of `(SIMULATOR_SEED, paymentId)` with default weights `85/8/4/3`).
- Controls: configurable delays and weights via env vars and a fixed `SIMULATOR_SEED` so runs are reproducible.
- `services/payments` calls `POST /v1/authorize` signed with `SIMULATOR_SHARED_SECRET` (`HMAC-SHA256("<timestamp>.<requestId>.<rawBody>")`). The simulator delivers callbacks to `POST /internal/processor-events` signed with `PAYMENTS_PROCESSOR_SECRET` using deterministic `eventId`s and exponential backoff retries (max 6 on network errors/`429`/`5xx`, permanent drop on other `4xx`).
- Pending callbacks are kept in memory (lost on simulator restart; a payments-side stale-`created` sweeper is planned later).
- The simulator port is internal-only in Docker Compose. It only uses fake test data and rejects Luhn-valid 13–19 digit strings. See [docs/SIMULATOR.md](./SIMULATOR.md).

## 8. Security rules

- Merchant API keys: prefix `rk_test_`, at least 32 random bytes, shown once, stored only as a hash, comparable in constant time, revocable.
- Test mode only. Reject and never log anything that looks like a real card number (Luhn check at the edge).
- Rate limits per API key and per IP. Request body size limits.
- Webhook URLs: HTTPS only in production, SSRF protection (reuse hookmend's blocked address ranges and DNS pinning).
- Secrets only from environment variables. No defaults in production, and startup fails if they are missing or weak.
- Logs: structured, with a request id, never including keys, secrets or full payloads.
- Least privilege: the service database user cannot drop tables; ledger tables have no update or delete grants for the app role.
- Dependencies pinned and scanned by Dependabot, CodeQL and secret scanning.
- Service auth to LedgerGuard: LedgerGuard has no production token endpoint, so the payments service signs short-lived HS256 JWTs with the shared secret, asking only for the roles needed for each call (using separate identities for posting/requesting vs sandbox reversal approval). The secret comes only from environment variables, is never committed or logged, and the ledger must not be reachable from outside the Docker network. A real deployment would use an identity provider.

## 9. Testing proof

- Property check: after any sequence of operations, total debits equal total credits.
- Concurrency test: N parallel captures of one payment produce exactly one capture.
- Idempotency replay tests, including races.
- Chaos tests: gateway down, ledger restart mid-flow, duplicated and reordered webhooks. No event lost, none applied twice.
- Load test with k6. Only measured numbers are ever quoted in docs or on a resume.

## 10. Build order

1. Run LedgerGuard v1.0.1 in Docker Compose and verify the contract with a smoke test (see [docs/LEDGER-CONTRACT.md](./LEDGER-CONTRACT.md)).
2. Payments API and state machine with idempotency and the outbox.
3. Gateway integration: outbox relay to hookmend-based gateway, signed delivery to merchants.
4. Simulator with scenarios and seeds.
5. Dashboard with live updates.
6. One-command Docker Compose, docs, demo video, measured load numbers.

Each phase ends with green CI and a reviewed pull request before the next starts.
