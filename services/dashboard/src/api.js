async function requestJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    throw new Error(json?.message || "Something went wrong. Please try again.");
  }
  return json;
}

export function createPayment(amountRupees, scenario) {
  return requestJson("/api/payments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amountRupees, scenario })
  });
}

export function capturePayment(paymentId) {
  return requestJson(`/api/payments/${encodeURIComponent(paymentId)}/capture`, {
    method: "POST"
  });
}

export function refundPayment(paymentId) {
  return requestJson(`/api/payments/${encodeURIComponent(paymentId)}/refund`, {
    method: "POST"
  });
}
