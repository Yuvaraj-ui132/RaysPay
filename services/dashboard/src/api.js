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

export function getAuthSession() {
  return requestJson("/api/auth/session");
}

export function signupMerchant(businessName, email, password) {
  return requestJson("/api/auth/signup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ businessName, email, password })
  });
}

export function loginMerchant(email, password) {
  return requestJson("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });
}

export function logoutMerchant() {
  return requestJson("/api/auth/logout", {
    method: "POST"
  });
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

export function listPaymentLinks() {
  return requestJson("/api/payment-links");
}

export function createPaymentLink({ amountRupees, description, feePayer, expiresAt = null }) {
  return requestJson("/api/payment-links", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      amountRupees,
      description,
      feePayer,
      ...(expiresAt ? { expiresAt } : {})
    })
  });
}

export function deactivatePaymentLink(linkId) {
  return requestJson(`/api/payment-links/${encodeURIComponent(linkId)}/deactivate`, {
    method: "POST"
  });
}
