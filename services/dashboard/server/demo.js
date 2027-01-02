import { createHash, randomBytes, randomUUID } from "node:crypto";

export const DEMO_COOKIE_NAME = "rayspay_demo_session";
export const DEMO_MERCHANT_NAME_PREFIX = "Rayspay Demo Session ";

export function hashSessionToken(rawToken) {
  return createHash("sha256").update(String(rawToken), "utf8").digest("hex");
}

export function generateSessionToken() {
  return randomBytes(32).toString("base64url");
}

export function parseCookies(headerValue) {
  const out = {};
  if (typeof headerValue !== "string" || headerValue.length === 0) {
    return out;
  }
  for (const part of headerValue.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function formatSessionCookie(name, value, maxAgeSeconds, { secure = false } = {}) {
  const safeMaxAge = Math.max(0, Math.floor(maxAgeSeconds));
  const secureAttr = secure ? "; Secure" : "";
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${safeMaxAge}${secureAttr}`;
}

export async function bootstrapMerchant({
  config,
  name,
  displayName = null,
  fetchFn = globalThis.fetch
}) {
  const timeout = () => AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000);
  const merchantBody = displayName ? { name, displayName } : { name };

  const merchantRes = await fetchFn(`${config.paymentsBaseUrl}/internal/merchants`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Token": config.paymentsAdminToken
    },
    body: JSON.stringify(merchantBody),
    signal: timeout()
  });
  if (merchantRes.status !== 201) {
    throw new Error(`Failed to bootstrap merchant (HTTP ${merchantRes.status})`);
  }
  const merchant = await merchantRes.json();
  if (!merchant?.merchantId || !merchant?.apiKey) {
    throw new Error("Payments service returned an incomplete merchant record");
  }

  const epRes = await fetchFn(`${config.paymentsBaseUrl}/v1/webhook-endpoints`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${merchant.apiKey}`,
      "Idempotency-Key": randomUUID()
    },
    body: JSON.stringify({ url: config.webhookTargetUrl }),
    signal: timeout()
  });
  if (epRes.status !== 201) {
    throw new Error(`Failed to register webhook endpoint (HTTP ${epRes.status})`);
  }
  const ep = await epRes.json();
  const webhookEndpointId = typeof ep?.id === "string" ? ep.id : null;
  let webhookSecret = typeof ep?.outgoingSecret === "string" && ep.outgoingSecret.trim()
    ? ep.outgoingSecret.trim()
    : null;
  if (!webhookSecret && webhookEndpointId) {
    const rotRes = await fetchFn(`${config.paymentsBaseUrl}/v1/webhook-endpoints/${webhookEndpointId}/rotate-secret`, {
      method: "POST",
      headers: { Authorization: `Bearer ${merchant.apiKey}` },
      signal: timeout()
    });
    if (rotRes.status !== 200) {
      throw new Error(`Failed to rotate webhook secret (HTTP ${rotRes.status})`);
    }
    const rot = await rotRes.json();
    webhookSecret = typeof rot?.outgoingSecret === "string" && rot.outgoingSecret.trim()
      ? rot.outgoingSecret.trim()
      : null;
  }
  if (!webhookSecret) {
    throw new Error("Payments service did not return a per-merchant webhook secret");
  }

  const recvRes = await fetchFn(
    `${config.receiverBaseUrl}/internal/merchants/${merchant.merchantId}/webhook-secret`,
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

  // API key and webhook secret stay strictly server-side; never logged or returned to browsers.
  return {
    merchantId: merchant.merchantId,
    apiKey: merchant.apiKey,
    webhookEndpointId
  };
}

export async function cleanupDemoMerchant({
  config,
  merchantId,
  apiKey = null,
  webhookEndpointId = null,
  fetchFn = globalThis.fetch
}) {
  const timeout = () => AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000);
  const result = { webhookDeleted: false, merchantDisabled: false, receiverSecretRemoved: false };

  if (apiKey && webhookEndpointId) {
    try {
      const res = await fetchFn(`${config.paymentsBaseUrl}/v1/webhook-endpoints/${encodeURIComponent(webhookEndpointId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: timeout()
      });
      result.webhookDeleted = res.ok || res.status === 404;
    } catch {
      result.webhookDeleted = false;
    }
  }

  if (merchantId) {
    try {
      const res = await fetchFn(`${config.paymentsBaseUrl}/v1/admin/merchants/${encodeURIComponent(merchantId)}/disable`, {
        method: "POST",
        headers: { "X-Admin-Token": config.paymentsAdminToken },
        signal: timeout()
      });
      result.merchantDisabled = res.ok || res.status === 404;
    } catch {
      result.merchantDisabled = false;
    }

    try {
      const res = await fetchFn(
        `${config.receiverBaseUrl}/internal/merchants/${encodeURIComponent(merchantId)}/webhook-secret`,
        {
          method: "DELETE",
          headers: { "X-Receiver-Admin-Token": config.receiverAdminToken },
          signal: timeout()
        }
      );
      result.receiverSecretRemoved = res.ok || res.status === 404;
    } catch {
      result.receiverSecretRemoved = false;
    }
  }

  return result;
}

export async function disableLeftoverDemoMerchants({
  config,
  fetchFn = globalThis.fetch,
  logger = console
}) {
  const timeout = () => AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000);
  let disabledCount = 0;
  try {
    const listRes = await fetchFn(`${config.paymentsBaseUrl}/v1/admin/merchants`, {
      headers: { "X-Admin-Token": config.paymentsAdminToken },
      signal: timeout()
    });
    if (!listRes.ok) {
      logger.warn?.(JSON.stringify({ level: "warn", msg: "demo_startup_sweep_list_failed", status: listRes.status }));
      return { disabledCount: 0, ok: false };
    }
    const merchants = await listRes.json();
    const list = Array.isArray(merchants) ? merchants : (merchants?.data ?? []);
    for (const m of list) {
      if (
        m?.id &&
        typeof m.name === "string" &&
        m.name.startsWith(DEMO_MERCHANT_NAME_PREFIX) &&
        m.status !== "disabled"
      ) {
        await cleanupDemoMerchant({ config, merchantId: m.id, fetchFn });
        disabledCount += 1;
      }
    }
    if (disabledCount > 0) {
      logger.log?.(JSON.stringify({ level: "info", msg: "demo_startup_sweep_completed", disabledCount }));
    }
    return { disabledCount, ok: true };
  } catch (err) {
    logger.warn?.(JSON.stringify({ level: "warn", msg: "demo_startup_sweep_error", error: err?.name ?? "error" }));
    return { disabledCount, ok: false };
  }
}

export function createDemoSessionManager({
  config,
  createContextFn,
  bootstrapFn = bootstrapMerchant,
  cleanupFn = cleanupDemoMerchant,
  fetchFn = globalThis.fetch,
  nowFn = Date.now
}) {
  const sessionsByHash = new Map();
  const cleanupPromises = new Set();
  let pendingCreations = 0;
  let cleanupTimer = null;

  const ttlMs = config.demoSessionTtlMs ?? 30 * 60 * 1000;
  const maxActive = config.demoMaxActiveSessions ?? 20;
  const cleanupIntervalMs = config.demoCleanupIntervalMs ?? 15_000;

  function expireByHash(tokenHash) {
    const session = sessionsByHash.get(tokenHash);
    if (!session) {
      return null;
    }
    sessionsByHash.delete(tokenHash);
    session.expired = true;
    session.context.close();
    const p = cleanupFn({
      config,
      merchantId: session.merchantId,
      apiKey: session.apiKey,
      webhookEndpointId: session.webhookEndpointId,
      fetchFn
    })
      .catch(() => null)
      .finally(() => {
        cleanupPromises.delete(p);
      });
    cleanupPromises.add(p);
    return p;
  }

  function sweepExpired() {
    const now = nowFn();
    const expiredHashes = [];
    for (const [tokenHash, session] of sessionsByHash.entries()) {
      if (now >= session.expiresAt) {
        expiredHashes.push(tokenHash);
      }
    }
    const jobs = expiredHashes.map((h) => expireByHash(h)).filter(Boolean);
    return Promise.all(jobs);
  }

  async function createSession() {
    await sweepExpired();
    if (sessionsByHash.size + pendingCreations >= maxActive) {
      const err = new Error("Maximum active demo sessions reached");
      err.code = "DEMO_SESSION_LIMIT_REACHED";
      throw err;
    }
    pendingCreations += 1;
    let merchantInfo = null;
    try {
      const shortId = randomUUID().slice(0, 8);
      merchantInfo = await bootstrapFn({
        config,
        name: `${DEMO_MERCHANT_NAME_PREFIX}${shortId}`,
        displayName: `Demo Visitor ${shortId}`,
        fetchFn
      });
      const rawToken = generateSessionToken();
      const tokenHash = hashSessionToken(rawToken);
      const createdAt = nowFn();
      const expiresAt = createdAt + ttlMs;
      const context = createContextFn({
        merchantId: merchantInfo.merchantId,
        apiKey: merchantInfo.apiKey
      });
      const session = {
        tokenHash,
        merchantId: merchantInfo.merchantId,
        apiKey: merchantInfo.apiKey,
        webhookEndpointId: merchantInfo.webhookEndpointId ?? null,
        createdAt,
        expiresAt,
        paymentCount: 0,
        paymentLinkCount: 0,
        expired: false,
        context
      };
      sessionsByHash.set(tokenHash, session);
      return { rawToken, session };
    } catch (err) {
      if (merchantInfo?.merchantId) {
        void cleanupFn({
          config,
          merchantId: merchantInfo.merchantId,
          apiKey: merchantInfo.apiKey,
          webhookEndpointId: merchantInfo.webhookEndpointId ?? null,
          fetchFn
        }).catch(() => null);
      }
      throw err;
    } finally {
      pendingCreations -= 1;
    }
  }

  function getActiveSessionFromCookieHeader(cookieHeader) {
    const cookies = parseCookies(cookieHeader);
    const rawToken = cookies[DEMO_COOKIE_NAME];
    if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
      return null;
    }
    const tokenHash = hashSessionToken(rawToken);
    const session = sessionsByHash.get(tokenHash);
    if (!session) {
      return null;
    }
    if (nowFn() >= session.expiresAt) {
      void expireByHash(tokenHash);
      return null;
    }
    return session;
  }

  async function endSessionFromCookieHeader(cookieHeader) {
    const cookies = parseCookies(cookieHeader);
    const rawToken = cookies[DEMO_COOKIE_NAME];
    if (!rawToken) {
      return false;
    }
    const tokenHash = hashSessionToken(rawToken);
    const p = expireByHash(tokenHash);
    if (!p) {
      return false;
    }
    await p;
    return true;
  }

  function startCleanupTimer() {
    if (!cleanupTimer) {
      cleanupTimer = setInterval(() => {
        void sweepExpired();
      }, cleanupIntervalMs);
      cleanupTimer.unref?.();
    }
  }

  function closeAll() {
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
      cleanupTimer = null;
    }
    for (const session of sessionsByHash.values()) {
      session.context.close();
    }
    sessionsByHash.clear();
  }

  function serializeSession(session) {
    return {
      demoMode: true,
      active: true,
      merchantId: session.merchantId,
      expiresAt: new Date(session.expiresAt).toISOString(),
      paymentCount: session.paymentCount,
      maxPayments: config.demoMaxPaymentsPerSession ?? 20,
      paymentLinkCount: session.paymentLinkCount ?? 0,
      maxPaymentLinks: config.demoMaxPaymentLinksPerSession ?? 10,
      maxAmountRupees: config.demoMaxAmountRupees ?? 1000,
      sessionTtlMinutes: Math.max(1, Math.round(ttlMs / 60_000))
    };
  }

  return {
    createSession,
    getActiveSessionFromCookieHeader,
    endSessionFromCookieHeader,
    sweepExpired,
    startCleanupTimer,
    closeAll,
    serializeSession,
    getActiveCount: () => sessionsByHash.size,
    waitForCleanups: () => Promise.all(Array.from(cleanupPromises))
  };
}
