/**
 * Fetches the authenticated merchant's payable balance from Rays Payments (`GET /v1/balances`).
 * Never holds or mints a LedgerGuard JWT, and never falls back to 0 on upstream failure.
 */
export async function readMerchantBalance({
  paymentsBaseUrl,
  apiKey,
  clientIp = "",
  timeoutMs = 5000,
  fetchFn = globalThis.fetch
}) {
  const headers = { Authorization: `Bearer ${apiKey}` };
  if (clientIp) {
    headers["X-Forwarded-For"] = clientIp;
  }
  const res = await fetchFn(`${paymentsBaseUrl}/v1/balances`, {
    headers,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    throw new Error(`Balance query failed with HTTP ${res.status}`);
  }
  const json = await res.json();
  if (typeof json?.merchantPaise !== "number" || !Number.isInteger(json.merchantPaise)) {
    throw new Error("Balance query returned invalid merchantPaise");
  }
  return {
    merchantPaise: json.merchantPaise,
    currency: typeof json.currency === "string" && json.currency.trim() ? json.currency.trim() : "INR",
    asOf: typeof json.asOf === "string" ? json.asOf : null,
    unavailable: false
  };
}
