package com.rayspay.payments.api;

import com.rayspay.payments.auth.ApiKeyGenerator;
import com.rayspay.payments.common.ApiException;
import com.rayspay.payments.common.PaymentsProperties;
import com.rayspay.payments.domain.PaymentStatus;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Handles idempotent payment creation (with transactional audit & outbox writes),
 * tenant-isolated reads, and keyset-paginated listing.
 */
@Service
public class PaymentApiService {

    private static final String CREATE_METHOD = "POST";
    private static final String CREATE_PATH = "/v1/payments";
    private static final String DUPLICATE_REF_CONSTRAINT = "uq_payments_merchant_reference";

    private final JdbcTemplate jdbcTemplate;
    private final ObjectMapper objectMapper;
    private final long idempotencyTtlHours;
    private final Clock clock = Clock.systemUTC();

    public PaymentApiService(
            JdbcTemplate jdbcTemplate,
            ObjectMapper objectMapper,
            PaymentsProperties properties) {
        this.jdbcTemplate = jdbcTemplate;
        this.objectMapper = objectMapper;
        this.idempotencyTtlHours = properties.getIdempotency().getTtlHours();
    }

    @Transactional
    public CreatePaymentResult createPayment(
            UUID merchantId,
            String idempotencyKey,
            CreatePaymentInput input) {
        Instant now = Instant.now(clock).truncatedTo(ChronoUnit.MICROS);
        Instant expiresAt = now.plus(idempotencyTtlHours, ChronoUnit.HOURS);
        String requestHash = computeCanonicalRequestHash(input);

        UUID reservationId = UUID.randomUUID();
        int inserted = jdbcTemplate.update(
                """
                INSERT INTO idempotency_keys (id, merchant_id, key, request_hash, created_at, expires_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT (merchant_id, key) DO NOTHING
                """,
                reservationId,
                merchantId,
                idempotencyKey,
                requestHash,
                Timestamp.from(now),
                Timestamp.from(expiresAt)
        );

        UUID activeKeyRowId = reservationId;
        if (inserted == 0) {
            IdempotencyRow existing = jdbcTemplate.queryForObject(
                    """
                    SELECT id, request_hash, response_status, response_body::text AS response_body_text, expires_at
                    FROM idempotency_keys
                    WHERE merchant_id = ? AND key = ?
                    FOR UPDATE
                    """,
                    (rs, rowNum) -> new IdempotencyRow(
                            rs.getObject("id", UUID.class),
                            rs.getString("request_hash").trim(),
                            (Integer) rs.getObject("response_status"),
                            rs.getString("response_body_text"),
                            rs.getTimestamp("expires_at").toInstant()
                    ),
                    merchantId,
                    idempotencyKey
            );

            if (existing == null) {
                throw new ApiException(HttpStatus.CONFLICT, "IDEMPOTENCY_IN_PROGRESS",
                        "Request with this Idempotency-Key is in progress", 1);
            }

            if (!existing.expiresAt().isAfter(now)) {
                // Expired key can be safely reused inside this transaction.
                jdbcTemplate.update(
                        """
                        UPDATE idempotency_keys
                        SET request_hash = ?, response_status = NULL, response_body = NULL,
                            created_at = ?, expires_at = ?
                        WHERE id = ?
                        """,
                        requestHash,
                        Timestamp.from(now),
                        Timestamp.from(expiresAt),
                        existing.id()
                );
                activeKeyRowId = existing.id();
            } else {
                if (existing.responseStatus() == null) {
                    throw new ApiException(HttpStatus.CONFLICT, "IDEMPOTENCY_IN_PROGRESS",
                            "Request with this Idempotency-Key is in progress", 1);
                }
                boolean sameHash = MessageDigest.isEqual(
                        requestHash.getBytes(StandardCharsets.UTF_8),
                        existing.requestHash().getBytes(StandardCharsets.UTF_8)
                );
                if (!sameHash) {
                    throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, "IDEMPOTENCY_KEY_REUSED",
                            "Idempotency-Key was already used with a different request payload");
                }
                return new CreatePaymentResult(existing.responseStatus(), existing.responseBody(), true);
            }
        }

        UUID paymentId = UUID.randomUUID();
        try {
            jdbcTemplate.update(
                    """
                    INSERT INTO payments (id, merchant_id, merchant_reference, amount_paise, currency, status, version, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
                    """,
                    paymentId,
                    merchantId,
                    input.merchantReference(),
                    input.amountPaise(),
                    input.currency(),
                    PaymentStatus.CREATED.dbValue(),
                    Timestamp.from(now),
                    Timestamp.from(now)
            );
        } catch (DataIntegrityViolationException ex) {
            if (isDuplicateMerchantReference(ex)) {
                throw new ApiException(HttpStatus.CONFLICT, "DUPLICATE_MERCHANT_REFERENCE",
                        "merchantReference already exists for this merchant");
            }
            throw ex;
        }

        jdbcTemplate.update(
                """
                INSERT INTO payment_events (id, payment_id, actor, from_status, to_status, reason, created_at)
                VALUES (?, ?, ?, NULL, ?, ?, ?)
                """,
                UUID.randomUUID(),
                paymentId,
                "merchant:" + merchantId,
                PaymentStatus.CREATED.dbValue(),
                "Payment created",
                Timestamp.from(now)
        );

        UUID eventId = UUID.randomUUID();
        Map<String, Object> outboxPayload = new LinkedHashMap<>();
        outboxPayload.put("eventId", eventId);
        outboxPayload.put("paymentId", paymentId);
        outboxPayload.put("merchantId", merchantId);
        outboxPayload.put("amountPaise", input.amountPaise());
        outboxPayload.put("currency", input.currency());
        outboxPayload.put("status", PaymentStatus.CREATED.dbValue());
        outboxPayload.put("createdAt", now);
        String outboxJson = objectMapper.writeValueAsString(outboxPayload);

        jdbcTemplate.update(
                """
                INSERT INTO outbox_events (id, aggregate_type, aggregate_id, event_type, payload, status, retry_count, next_attempt_at, created_at)
                VALUES (?, 'PAYMENT', ?, 'payment.created', ?::jsonb, 'PENDING', 0, ?, ?)
                """,
                eventId,
                paymentId,
                outboxJson,
                Timestamp.from(now),
                Timestamp.from(now)
        );

        PaymentResponse response = new PaymentResponse(
                paymentId,
                PaymentStatus.CREATED.dbValue(),
                input.amountPaise(),
                input.currency(),
                input.merchantReference(),
                now
        );
        String responseJson = objectMapper.writeValueAsString(response);

        jdbcTemplate.update(
                """
                UPDATE idempotency_keys
                SET response_status = ?, response_body = ?::jsonb
                WHERE id = ?
                """,
                HttpStatus.CREATED.value(),
                responseJson,
                activeKeyRowId
        );

        return new CreatePaymentResult(HttpStatus.CREATED.value(), responseJson, false);
    }

    @Transactional(readOnly = true)
    public PaymentResponse getPayment(UUID merchantId, UUID paymentId) {
        List<PaymentResponse> rows = jdbcTemplate.query(
                """
                SELECT id, status, amount_paise, currency, merchant_reference, created_at
                FROM payments
                WHERE id = ? AND merchant_id = ?
                """,
                PaymentApiService::mapPaymentResponse,
                paymentId,
                merchantId
        );
        if (rows.isEmpty()) {
            throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "Payment not found");
        }
        return rows.getFirst();
    }

    @Transactional(readOnly = true)
    public PaymentPageResponse listPayments(
            UUID merchantId,
            PaymentStatus statusFilter,
            int limit,
            PaymentCursor cursor) {
        StringBuilder sql = new StringBuilder(
                """
                SELECT id, status, amount_paise, currency, merchant_reference, created_at
                FROM payments
                WHERE merchant_id = ?
                """
        );
        List<Object> params = new ArrayList<>();
        params.add(merchantId);

        if (statusFilter != null) {
            sql.append(" AND status = ?");
            params.add(statusFilter.dbValue());
        }
        if (cursor != null) {
            sql.append(" AND (created_at < ? OR (created_at = ? AND id < ?))");
            Timestamp ts = Timestamp.from(cursor.createdAt());
            params.add(ts);
            params.add(ts);
            params.add(cursor.id());
        }

        sql.append(" ORDER BY created_at DESC, id DESC LIMIT ?");
        params.add(limit + 1);

        List<PaymentResponse> rows = jdbcTemplate.query(sql.toString(), PaymentApiService::mapPaymentResponse, params.toArray());
        boolean hasMore = rows.size() > limit;
        List<PaymentResponse> page = hasMore ? rows.subList(0, limit) : rows;
        String nextCursor = null;
        if (hasMore && !page.isEmpty()) {
            PaymentResponse last = page.getLast();
            nextCursor = new PaymentCursor(last.createdAt(), last.id()).encode();
        }
        return new PaymentPageResponse(page, nextCursor, hasMore);
    }

    private String computeCanonicalRequestHash(CreatePaymentInput input) {
        Map<String, Object> canonical = new LinkedHashMap<>();
        canonical.put("amountPaise", input.amountPaise());
        canonical.put("currency", input.currency());
        canonical.put("merchantReference", input.merchantReference());
        canonical.put("method", CREATE_METHOD);
        canonical.put("path", CREATE_PATH);
        return ApiKeyGenerator.sha256Hex(objectMapper.writeValueAsString(canonical));
    }

    private static boolean isDuplicateMerchantReference(DataIntegrityViolationException ex) {
        Throwable cursor = ex;
        while (cursor != null) {
            String msg = cursor.getMessage();
            if (msg != null && msg.contains(DUPLICATE_REF_CONSTRAINT)) {
                return true;
            }
            cursor = cursor.getCause();
        }
        return false;
    }

    private static PaymentResponse mapPaymentResponse(ResultSet rs, int rowNum) throws SQLException {
        return new PaymentResponse(
                rs.getObject("id", UUID.class),
                rs.getString("status"),
                rs.getLong("amount_paise"),
                rs.getString("currency").trim(),
                rs.getString("merchant_reference"),
                rs.getTimestamp("created_at").toInstant()
        );
    }

    private record IdempotencyRow(
            UUID id,
            String requestHash,
            Integer responseStatus,
            String responseBody,
            Instant expiresAt
    ) {
    }

    public record CreatePaymentResult(int status, String bodyJson, boolean replayed) {
    }
}
