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
    const err = new Error(json?.message || "Something went wrong. Please try again.");
    err.status = res.status;
    err.code = json?.code ?? null;
    throw err;
  }
  return json;
}

export function getDemoSession() {
  return requestJson("/api/demo/session");
}

export function startDemoSession() {
  return requestJson("/api/demo/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({})
  });
}

export function endDemoSession() {
  return requestJson("/api/demo/end", {
    method: "POST"
  });
}

export function createPayment(amountRupees, scenario) {
  return requestJson("/api/payments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amountRupees, scenario })
  });
}

export function createCheckoutSession(amountRupees, feePayer = "merchant") {
  return requestJson("/api/checkout/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amountRupees, feePayer })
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
