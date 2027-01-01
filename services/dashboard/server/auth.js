import { randomUUID } from "node:crypto";

export const SESSION_COOKIE_NAME = "rayspay_session";

export function formatStrictSessionCookie(name, value, maxAgeSeconds, { secure = false } = {}) {
  const safeMaxAge = Math.max(0, Math.floor(maxAgeSeconds));
  const secureAttr = secure ? "; Secure" : "";
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${safeMaxAge}${secureAttr}`;
}

/**
 * Returns the direct socket peer IP, ignoring any X-Forwarded-For sent by the browser.
 * Safe when Rays runs with PAYMENTS_TRUST_PROXY_HOPS=1 and port 8080 stays private.
 */
export function resolveClientIp(req) {
  const raw = req?.socket?.remoteAddress ?? req?.connection?.remoteAddress ?? "";
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.toLowerCase().startsWith("::ffff:")) {
    return trimmed.slice(7);
  }
  return trimmed;
}

/**
 * Rejects cross-site state-changing browser requests using Sec-Fetch-Site, Origin, and Referer.
 * Requests without browser fetch metadata (e.g. CLI/tests) are allowed.
 */
export function isCrossSiteRequest(req) {
  const secFetchSite = req?.headers?.["sec-fetch-site"];
  if (typeof secFetchSite === "string" && secFetchSite.trim()) {
    const normalized = secFetchSite.trim().toLowerCase();
    if (normalized !== "same-origin" && normalized !== "none") {
      return true;
    }
  }
  const hostHeader = typeof req?.headers?.host === "string" ? req.headers.host.trim().toLowerCase() : "";
  const originHeader = req?.headers?.origin;
  if (typeof originHeader === "string" && originHeader.trim()) {
    try {
      const originUrl = new URL(originHeader.trim());
      if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
        return true;
      }
      if (!hostHeader || originUrl.host.toLowerCase() !== hostHeader) {
        return true;
      }
    } catch {
      return true;
    }
  } else if (typeof req?.headers?.referer === "string" && req.headers.referer.trim()) {
    try {
      const refUrl = new URL(req.headers.referer.trim());
      if (refUrl.protocol !== "http:" && refUrl.protocol !== "https:") {
        return true;
      }
      if (!hostHeader || refUrl.host.toLowerCase() !== hostHeader) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

export function buildPaymentsHeaders({ token = null, clientIp = "", extra = {} } = {}) {
  const headers = { ...extra };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  // Always overwrite X-Forwarded-For with the direct client socket IP (never pass browser headers).
  if (clientIp) {
    headers["X-Forwarded-For"] = clientIp;
  }
  return headers;
}

/**
 * Ensures the built-in webhook receiver is registered once for the merchant with its own secret.
 * Uses only config.webhookTargetUrl (never any browser-supplied URL).
 * Never logs session tokens or webhook secrets.
 */
export function createMerchantWebhookRegistrar({ config, fetchFn = globalThis.fetch }) {
  const registeredMerchants = new Set();
  const inFlight = new Map();

  async function registerOnce(merchantId, sessionToken, clientIp = "") {
    const timeout = () => AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000);

    const listRes = await fetchFn(`${config.paymentsBaseUrl}/v1/webhook-endpoints`, {
      headers: buildPaymentsHeaders({ token: sessionToken, clientIp }),
      signal: timeout()
    });
    if (!listRes.ok) {
      throw new Error(`Failed to list webhook endpoints (HTTP ${listRes.status})`);
    }
    const listJson = await listRes.json();
    const endpoints = Array.isArray(listJson?.data) ? listJson.data : [];
    const existing = endpoints.find((ep) => ep?.url === config.webhookTargetUrl && ep?.id);

    let webhookSecret = null;
    if (existing) {
      const rotRes = await fetchFn(
        `${config.paymentsBaseUrl}/v1/webhook-endpoints/${encodeURIComponent(existing.id)}/rotate-secret`,
        {
          method: "POST",
          headers: buildPaymentsHeaders({ token: sessionToken, clientIp }),
          signal: timeout()
        }
      );
      if (rotRes.status !== 200) {
        throw new Error(`Failed to rotate webhook secret (HTTP ${rotRes.status})`);
      }
      const rotJson = await rotRes.json();
      webhookSecret = typeof rotJson?.outgoingSecret === "string" && rotJson.outgoingSecret.trim()
        ? rotJson.outgoingSecret.trim()
        : null;
    } else {
      const createRes = await fetchFn(`${config.paymentsBaseUrl}/v1/webhook-endpoints`, {
        method: "POST",
        headers: buildPaymentsHeaders({
          token: sessionToken,
          clientIp,
          extra: {
            "Content-Type": "application/json",
            "Idempotency-Key": randomUUID()
          }
        }),
        body: JSON.stringify({ url: config.webhookTargetUrl }),
        signal: timeout()
      });
      if (createRes.status !== 201) {
        throw new Error(`Failed to register webhook endpoint (HTTP ${createRes.status})`);
      }
      const created = await createRes.json();
      const endpointId = typeof created?.id === "string" ? created.id : null;
      webhookSecret = typeof created?.outgoingSecret === "string" && created.outgoingSecret.trim()
        ? created.outgoingSecret.trim()
        : null;
      if (!webhookSecret && endpointId) {
        const rotRes = await fetchFn(
          `${config.paymentsBaseUrl}/v1/webhook-endpoints/${encodeURIComponent(endpointId)}/rotate-secret`,
          {
            method: "POST",
            headers: buildPaymentsHeaders({ token: sessionToken, clientIp }),
            signal: timeout()
          }
        );
        if (rotRes.status !== 200) {
          throw new Error(`Failed to rotate webhook secret (HTTP ${rotRes.status})`);
        }
        const rotJson = await rotRes.json();
        webhookSecret = typeof rotJson?.outgoingSecret === "string" && rotJson.outgoingSecret.trim()
          ? rotJson.outgoingSecret.trim()
          : null;
      }
    }

    if (!webhookSecret) {
      throw new Error("Payments service did not return a per-merchant webhook secret");
    }

    const recvRes = await fetchFn(
      `${config.receiverBaseUrl}/internal/merchants/${encodeURIComponent(merchantId)}/webhook-secret`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Receiver-Admin-Token": config.receiverAdminToken
        },
        body: JSON.stringify({ secret: webhookSecret }),
        signal: timeout()
      }
    );
    if (recvRes.status !== 200) {
      throw new Error(`Failed to register webhook secret with receiver (HTTP ${recvRes.status})`);
    }
    registeredMerchants.add(merchantId);
    return { ready: true };
  }

  return {
    async ensureRegistered({ merchantId, sessionToken, clientIp = "" }) {
      if (registeredMerchants.has(merchantId)) {
        return { ready: true };
      }
      if (inFlight.has(merchantId)) {
        return inFlight.get(merchantId);
      }
      const p = registerOnce(merchantId, sessionToken, clientIp).finally(() => {
        inFlight.delete(merchantId);
      });
      inFlight.set(merchantId, p);
      return p;
    },
    isRegistered: (merchantId) => registeredMerchants.has(merchantId)
  };
}
