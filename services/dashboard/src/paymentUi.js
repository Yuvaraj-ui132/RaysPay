export const SCENARIO_OPTIONS = [
  { value: "success", label: "success" },
  { value: "insufficient_funds", label: "insufficient_funds" },
  { value: "bank_timeout", label: "bank_timeout" },
  { value: "late_callback", label: "late_callback" },
  { value: "duplicate_callback", label: "duplicate_callback" },
  { value: "out_of_order", label: "out_of_order" },
  { value: "random", label: "random" }
];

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
