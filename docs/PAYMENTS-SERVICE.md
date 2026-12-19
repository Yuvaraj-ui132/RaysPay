# Payments Service (`services/payments`)

> **TEST MODE ONLY — FAKE MONEY.** Never submit real card numbers, real bank details, or production credentials.

The payments service is a Java 21 / Spring Boot (`4.2.0`) service using **Spring Data JPA** (chosen so entities, optimistic/pessimistic locking, and repository queries map cleanly with minimal boilerplate), **JdbcTemplate** for explicit atomic SQL idempotency reservations and keyset pagination, and PostgreSQL + Flyway.

For HTTP endpoint contracts, `curl` examples, error codes, and idempotency rules, see [docs/API.md](./API.md).

## Schema (`V1`–`V2`)

| Table | Key Columns & Database-Enforced Rules |
| --- | --- |
| `merchants` | `id`, `name`, `created_at` |
| `api_keys` | `id`, `merchant_id`, `key_prefix` (unique), `key_hash` (`CHAR(64)` SHA-256 hex, unique), `created_at`, `revoked_at`. **No plaintext key column exists.** |
| `payments` | `id`, `merchant_id`, optional `merchant_reference` (`UNIQUE (merchant_id, merchant_reference)`), `amount_paise` (`BIGINT CHECK > 0`), `currency` (`CHAR(3) CHECK = 'INR'`), `status` (`CHECK` in 5 states + `BEFORE UPDATE` transition trigger), `ledger_capture_journal_id`, `ledger_refund_journal_id`, `failure_reason`, `version`, timestamps. Keyset indexes added in `V2__payments_keyset_index.sql`. |
| `payment_events` | `id`, `payment_id`, `actor`, `from_status`, `to_status`, `reason`, `created_at`. **Append-only** via `BEFORE UPDATE OR DELETE` and `BEFORE TRUNCATE` triggers. |
| `idempotency_keys` | `id`, `merchant_id`, `key` (`UNIQUE (merchant_id, key)`), `request_hash`, `response_status`, `response_body`, `created_at`, `expires_at` (24h TTL with scheduled batched cleanup). |
| `outbox_events` | `id`, `aggregate_type`, `aggregate_id`, `event_type`, `payload`, `status` (`PENDING`, `PUBLISHED`, `DEAD_LETTER`), `retry_count`, `next_attempt_at`, `last_error`, `created_at` |

## Payment State Machine

Implemented in `PaymentStateMachine` (`canTransition(from, to)` and `@Transactional transition(payment, to, reason)`) and mirrored by the `trg_enforce_payment_status_transition` database trigger:

- `created` → `authorized` or `failed`
- `authorized` → `captured` or `failed`
- `captured` → `refunded`
- `failed` and `refunded` are terminal (`IllegalPaymentTransitionException` → HTTP `409 Conflict`).

## Security & Runtime Limits

- **Merchant API key format:** `rk_test_<base64url>` from at least 32 `SecureRandom` bytes (`51+` chars). Stored only as a 16-character `key_prefix` plus 64-character SHA-256 `key_hash`.
- **`/v1/**` filter (`MerchantApiKeyFilter`):** Requires `Authorization: Bearer rk_test_...`, looks up by `key_prefix`, verifies the SHA-256 digest with constant-time `MessageDigest.isEqual`, and returns an identical `401` JSON `{code, message, requestId}` for missing, malformed, non-`rk_test_`, unknown, or revoked keys.
- **Real card data guard (`RealCardDataGuard`):** A **best-effort test-mode safeguard, not a security control**. It scans JSON string values, `merchantReference`, and non-UUID `Idempotency-Key` values for standalone 13–19 digit Luhn-valid sequences (allowing single spaces or hyphens between digit groups) and rejects matches with `422 REAL_CARD_DATA_REJECTED` without echoing or logging the value. Canonical UUID `Idempotency-Key` values (`8-4-4-4-12` hex digits) are skipped, and digit runs touching letters or digits on either side are ignored; it does not detect card numbers split by other separators or hidden in longer digit strings.
- **Rate limits (single-instance, in-memory):** Fixed 60-second windows with bounded bucket maps and eviction. Per-IP runs **before** authentication (`PAYMENTS_RATE_LIMIT_IP_PER_MINUTE`, default `300`); per-API-key runs **after** authentication (`PAYMENTS_RATE_LIMIT_KEY_PER_MINUTE`, default `60`). Client IP uses socket address unless `PAYMENTS_TRUST_PROXY_HOPS > 0`, taking the Nth entry from the right of `X-Forwarded-For`. Because limits are held in memory, they are **per instance only** (not shared across multiple replicas).
- **Amount & payload caps:** `PAYMENTS_MAX_AMOUNT_PAISE` (default `10000000`) and `PAYMENTS_MAX_BODY_BYTES` (default `16384`, 16 KB).
- **`POST /internal/merchants`:** Bootstraps a merchant and returns the plaintext `rk_test_` key once. Protected by `X-Admin-Token` against `PAYMENTS_ADMIN_TOKEN` (fail-closed at startup: non-blank, `>= 24` chars, not `change-me`; constant-time check).
- **Actuator:** Only `/actuator/health` is exposed (`show-details: never`).

## Running Tests

Requires **JDK 21**, **Maven 3.9+**, and **Docker** (for Testcontainers PostgreSQL):

```bash
mvn -f services/payments/pom.xml test -B
```

Or run the Compose stack locally using [docs/LOCAL-DEV.md](./LOCAL-DEV.md).
