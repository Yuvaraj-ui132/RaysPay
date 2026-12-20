export const SCENARIO_OPTIONS = [
  { value: "success", label: "success", hint: "Authorizes shortly after callback" },
  { value: "insufficient_funds", label: "insufficient_funds", hint: "Declines with insufficient funds" },
  { value: "bank_timeout", label: "bank_timeout", hint: "Delays 30s then fails with timeout" },
  { value: "late_callback", label: "late_callback", hint: "Authorizes after an 8s delay" },
  { value: "duplicate_callback", label: "duplicate_callback", hint: "Sends identical event twice (deduped)" },
  { value: "out_of_order", label: "out_of_order", hint: "Succeeds then sends ignored failure" },
  { value: "random", label: "random", hint: "Seeded weighted random outcome" }
];

export const FAKE_PAYMENT_METHODS = [
  { value: "test_card", label: "Test Card (simulator)" },
  { value: "test_upi", label: "Test UPI (simulator)" },
  { value: "test_netbanking", label: "Test Netbanking (simulator)" }
];

export const PAYMENT_STATUSES = ["created", "authorized", "captured", "failed", "refunded"];

const STATUS_BADGE_MAP = {
  created: { label: "Created", className: "badge badge-created" },
  authorized: { label: "Authorized", className: "badge badge-authorized" },
  captured: { label: "Captured", className: "badge badge-captured" },
  failed: { label: "Failed", className: "badge badge-failed" },
  refunded: { label: "Refunded", className: "badge badge-refunded" }
};

export function getStatusBadge(status) {
  return STATUS_BADGE_MAP[status] ?? { label: "Unknown", className: "badge badge-created" };
}

export function canCapturePayment(status) {
  return status === "authorized";
}

export function canRefundPayment(status) {
  return status === "captured";
}

/**
 * Matches services/payments FeeCalculator: 2% integer arithmetic, rounded half up, in paise.
 */
export function calculateFeePaise(amountPaise) {
  const amt = Number(amountPaise ?? 0);
  if (!Number.isFinite(amt) || amt <= 0) return 0;
  return Math.floor((amt * 2 + 50) / 100);
}

export function formatRupeesFromPaise(paise) {
  const num = Number(paise ?? 0);
  const sign = num < 0 ? "-" : "";
  return `${sign}Rs ${(Math.abs(num) / 100).toFixed(2)}`;
}

export function formatTime(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function formatDateTime(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${formatTime(isoString)}`;
}

/**
 * Computes real KPIs strictly from the stream's payments (last 100 this session).
 * Returns successRatePct = null when (captured + failed) === 0 (never divides by zero).
 */
export function computeKpis(payments = []) {
  let capturedCount = 0;
  let failedCount = 0;
  let capturedVolumePaise = 0;
  let feesCollectedPaise = 0;

  for (const p of payments) {
    if (p?.status === "captured") {
      capturedCount += 1;
      const amt = Number(p.amountPaise ?? 0);
      capturedVolumePaise += amt;
      feesCollectedPaise += calculateFeePaise(amt);
    } else if (p?.status === "failed") {
      failedCount += 1;
    }
  }

  const denominator = capturedCount + failedCount;
  const successRatePct = denominator === 0 ? null : Math.round((capturedCount / denominator) * 1000) / 10;

  return {
    totalPayments: payments.length,
    capturedCount,
    failedCount,
    capturedVolumePaise,
    feesCollectedPaise,
    successRatePct
  };
}

export function filterPaymentsByStatus(payments = [], filter = "all") {
  if (!filter || filter === "all") {
    return payments;
  }
  return payments.filter((p) => p?.status === filter);
}

/**
 * Derives the verification timeline purely from real payment status & webhook feed events.
 * Uses null timestamps when unknown (never invents timestamps).
 */
export function deriveVerificationSteps(payment, webhooks = []) {
  if (!payment) return [];
  const status = payment.status;
  const matching = webhooks.filter((w) => w?.paymentId === payment.id);
  const byType = new Map();
  for (const w of matching) {
    if (!byType.has(w.eventType)) {
      byType.set(w.eventType, w);
    }
  }

  const isFailed = status === "failed";
  const isAuthorizedOrLater = status === "authorized" || status === "captured" || status === "refunded";
  const isCapturedOrLater = status === "captured" || status === "refunded";
  const isRefunded = status === "refunded";

  const createdAt = payment.createdAt || byType.get("payment.created")?.receivedAt || null;
  const authWebhook = byType.get("payment.authorized");
  const failWebhook = byType.get("payment.failed");
  const capWebhook = byType.get("payment.captured");
  const refWebhook = byType.get("payment.refunded");

  const bankState = isFailed ? "failed" : isAuthorizedOrLater ? "done" : "in_progress";
  const bankLabel = isFailed
    ? "Bank response (failed)"
    : isAuthorizedOrLater
      ? "Bank response (authorized)"
      : "Bank response";
  const bankTimestamp = isFailed ? failWebhook?.receivedAt ?? null : authWebhook?.receivedAt ?? null;

  const expectedWebhookTypes = isRefunded
    ? ["payment.created", "payment.authorized", "payment.captured", "payment.refunded"]
    : isCapturedOrLater
      ? ["payment.created", "payment.authorized", "payment.captured"]
      : isFailed
        ? ["payment.created", "payment.failed"]
        : isAuthorizedOrLater
          ? ["payment.created", "payment.authorized"]
          : ["payment.created"];

  const anyInvalidSig = matching.some((w) => w.signatureVerified === false);
  const allExpectedArrived = expectedWebhookTypes.every((t) => byType.has(t));
  const verifiedCount = matching.filter((w) => w.signatureVerified === true).length;
  const latestWebhookTime =
    matching.length > 0
      ? matching.reduce((latest, w) => (!latest || (w.receivedAt && w.receivedAt > latest) ? w.receivedAt : latest), null)
      : null;

  let webhookState = "not_reached";
  let webhookDetail = "Waiting for webhook delivery";
  if (anyInvalidSig) {
    webhookState = "failed";
    webhookDetail = "Invalid signature reported by receiver";
  } else if (allExpectedArrived && matching.length > 0) {
    webhookState = "done";
    webhookDetail = `${verifiedCount} event${verifiedCount === 1 ? "" : "s"} — signature verified`;
  } else if (matching.length > 0) {
    webhookState = "in_progress";
    webhookDetail = `${verifiedCount}/${expectedWebhookTypes.length} expected delivered (signature verified)`;
  } else {
    webhookState = "in_progress";
    webhookDetail = "Awaiting delivery via hookmend";
  }

  return [
    {
      key: "created",
      label: "Created",
      state: "done",
      detail: formatRupeesFromPaise(payment.amountPaise),
      timestamp: createdAt
    },
    {
      key: "sent_to_simulator",
      label: "Sent to bank simulator",
      state: isAuthorizedOrLater || isFailed ? "done" : "in_progress",
      detail: isAuthorizedOrLater || isFailed ? "Authorization request delivered" : "Waiting for simulator callback",
      timestamp: null
    },
    {
      key: "bank_response",
      label: bankLabel,
      state: bankState,
      detail: isFailed
        ? "Authorization declined (no money moved)"
        : isAuthorizedOrLater
          ? "Hold confirmed by simulator"
          : "Awaiting authorization result",
      timestamp: bankTimestamp
    },
    {
      key: "captured",
      label: "Captured",
      state: isCapturedOrLater ? "done" : status === "authorized" ? "in_progress" : "not_reached",
      detail: isCapturedOrLater
        ? `Fee ${formatRupeesFromPaise(calculateFeePaise(payment.amountPaise))}`
        : status === "authorized"
          ? "Ready to capture"
          : "Not reached",
      timestamp: capWebhook?.receivedAt ?? null
    },
    {
      key: "ledger_posted",
      label: "Ledger posted (clearing / merchant / fees)",
      state: isCapturedOrLater ? "done" : "not_reached",
      detail: isRefunded
        ? "Reversed cleanly in LedgerGuard"
        : isCapturedOrLater
          ? "Balanced double-entry journal posted"
          : "Not reached",
      timestamp: capWebhook?.receivedAt ?? null
    },
    {
      key: "webhooks_verified",
      label: "Webhooks delivered & signature verified",
      state: webhookState,
      detail: webhookDetail,
      timestamp: latestWebhookTime
    },
    {
      key: "refunded",
      label: "Refunded",
      state: isRefunded ? "done" : "not_reached",
      detail: isRefunded ? "Full reversal completed" : "Not applicable",
      timestamp: refWebhook?.receivedAt ?? null
    }
  ];
}
