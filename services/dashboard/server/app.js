import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import {
  SESSION_COOKIE_NAME,
  buildPaymentsHeaders,
  createMerchantWebhookRegistrar,
  formatStrictSessionCookie,
  isCrossSiteRequest,
  resolveClientIp
} from "./auth.js";
import { ALLOWED_SCENARIOS, DEFAULT_ALLOWED_HOSTS } from "./config.js";
import {
  DEMO_COOKIE_NAME,
  createDemoSessionManager,
  formatSessionCookie,
  hashSessionToken,
  parseCookies
} from "./demo.js";
import { createDiffTracker } from "./diff.js";
import { readMerchantBalance } from "./ledger.js";

const HOST_IPV6_RE = /^\[([0-9a-fA-F:]+)\](?::([1-9]\d{0,4}))?$/;
const HOST_NAME_RE = /^([A-Za-z0-9.-]+)(?::([1-9]\d{0,4}))?$/;

export function isAllowedHost(hostHeader, allowedHosts = DEFAULT_ALLOWED_HOSTS) {
  if (typeof hostHeader !== "string" || hostHeader.length === 0 || hostHeader.length > 255) {
    return false;
  }
  let hostname;
  let portStr;
  if (hostHeader.startsWith("[")) {
    const match = HOST_IPV6_RE.exec(hostHeader);
    if (!match) return false;
    hostname = match[1].toLowerCase();
    portStr = match[2];
  } else {
    const match = HOST_NAME_RE.exec(hostHeader);
    if (!match) return false;
    hostname = match[1].toLowerCase();
    if (hostname.endsWith(".")) return false;
    portStr = match[2];
  }
  if (portStr !== undefined) {
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  const normalized = allowedHosts instanceof Set
    ? allowedHosts
    : new Set(allowedHosts.map((h) => String(h).trim().toLowerCase().replace(/^\[|\]$/g, "")));
  return normalized.has(hostname);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_RUPEES = 1;
const MAX_RUPEES = 100_000;
const ALLOWED_FEE_PAYERS = new Set(["merchant", "customer"]);

export function validateCreatePaymentBody(body, maxRupees = MAX_RUPEES) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, message: "Request body must be a JSON object" };
  }
  const allowedKeys = new Set(["amountRupees", "scenario"]);
  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, message: "Unknown field in request body" };
    }
  }

  const { amountRupees, scenario = "success" } = body;
  if (typeof amountRupees !== "number" || !Number.isInteger(amountRupees)) {
    return { ok: false, message: "amountRupees must be an integer" };
  }
  if (amountRupees < MIN_RUPEES || amountRupees > maxRupees) {
    return { ok: false, message: `amountRupees must be between ${MIN_RUPEES} and ${maxRupees}` };
  }
  if (typeof scenario !== "string" || !ALLOWED_SCENARIOS.includes(scenario)) {
    return { ok: false, message: "Unknown scenario value" };
  }
  return { ok: true, amountPaise: amountRupees * 100, scenario };
}

export function validateCreateCheckoutBody(body, maxRupees = MAX_RUPEES) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, message: "Request body must be a JSON object" };
  }
  const allowedKeys = new Set(["amountRupees", "feePayer"]);
  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, message: "Unknown field in request body" };
    }
  }
  const { amountRupees, feePayer = "merchant" } = body;
  if (typeof amountRupees !== "number" || !Number.isInteger(amountRupees)) {
    return { ok: false, message: "amountRupees must be an integer" };
  }
  if (amountRupees < MIN_RUPEES || amountRupees > maxRupees) {
    return { ok: false, message: `amountRupees must be between ${MIN_RUPEES} and ${maxRupees}` };
  }
  if (typeof feePayer !== "string" || !ALLOWED_FEE_PAYERS.has(feePayer)) {
    return { ok: false, message: "feePayer must be 'merchant' or 'customer'" };
  }
  return { ok: true, amountPaise: amountRupees * 100, feePayer };
}

export function isValidUuid(value) {
  return typeof value === "string" && UUID_RE.test(value);
}

function forwardRateLimit(upstream, res) {
  const retryAfter = upstream.headers?.get?.("retry-after");
  if (retryAfter && /^\d+$/.test(retryAfter.trim())) {
    res.setHeader("Retry-After", retryAfter.trim());
  }
  return sendError(res, 429, "RATE_LIMIT_EXCEEDED", "Payments service rate limit exceeded; please retry shortly");
}

function sendError(res, status, code, message) {
  return res.status(status).json({ code, message });
}

function sanitizePayment(raw) {
  return {
    id: raw.id,
    status: raw.status,
    amountPaise: raw.amountPaise,
    currency: raw.currency,
    merchantReference: raw.merchantReference ?? null,
    createdAt: raw.createdAt
  };
}

function sanitizeWebhook(raw) {
  return {
    eventId: raw.eventId,
    eventType: raw.eventType,
    paymentId: raw.payload?.paymentId ?? null,
    signatureVerified: Boolean(raw.signatureVerified),
    receivedAt: raw.receivedAt
  };
}

function formatSseMessage(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function isSafeHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > 2048) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function createDashboardApp({
  config,
  merchantState = null,
  staticDir = null,
  fetchFn = globalThis.fetch,
  readBalancesFn = readMerchantBalance,
  nowFn = Date.now,
  demoBootstrapFn = undefined,
  demoCleanupFn = undefined
}) {
  const app = express();
  app.disable("x-powered-by");

  const demoMode = Boolean(config.demoMode);
  const cookieSecure = Boolean(config.cookieSecure);
  const maxRupees = demoMode ? (config.demoMaxAmountRupees ?? 1000) : MAX_RUPEES;
  const maxPaymentsPerSession = config.demoMaxPaymentsPerSession ?? 20;
  const maxPaymentLinksPerSession = config.demoMaxPaymentLinksPerSession ?? 10;
  const sessionTtlMs = config.demoSessionTtlMs ?? 30 * 60 * 1000;

  const allowedHostSet = new Set(
    (config.allowedHosts ?? DEFAULT_ALLOWED_HOSTS).map((h) =>
      String(h).trim().toLowerCase().replace(/^\[|\]$/g, "")
    )
  );
  app.use((req, res, next) => {
    if (!isAllowedHost(req.headers.host, allowedHostSet)) {
      return sendError(res, 403, "INVALID_HOST", "Forbidden host header");
    }
    return next();
  });

  // Reject cross-site state-changing requests on /api/** (CSRF defense-in-depth alongside SameSite=Strict).
  app.use("/api", (req, res, next) => {
    if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH" || req.method === "DELETE") {
      if (isCrossSiteRequest(req)) {
        return sendError(res, 403, "CSRF_REJECTED", "Cross-site request rejected");
      }
    }
    return next();
  });

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", "data:"],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          objectSrc: ["'none'"]
        }
      },
      crossOriginEmbedderPolicy: false
    })
  );

  const rateLimitKey = (req) => resolveClientIp(req) || "unknown";
  const rateLimitValidate = { xForwardedForHeader: false };

  const postLimiter = rateLimit({
    windowMs: 60_000,
    max: config.rateLimitPerMinute ?? 120,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: rateLimitKey,
    validate: rateLimitValidate,
    handler: (_req, res) => sendError(res, 429, "RATE_LIMIT_EXCEEDED", "Too many requests")
  });

  const authSessionLimiter = rateLimit({
    windowMs: 60_000,
    max: config.rateLimitPerMinute ?? 120,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: rateLimitKey,
    validate: rateLimitValidate,
    handler: (_req, res) => sendError(res, 429, "RATE_LIMIT_EXCEEDED", "Too many requests")
  });

  const sseLimiter = rateLimit({
    windowMs: 60_000,
    max: config.rateLimitPerMinute ?? 120,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: rateLimitKey,
    validate: rateLimitValidate,
    handler: (_req, res) => sendError(res, 429, "RATE_LIMIT_EXCEEDED", "Too many requests")
  });

  const demoCreateLimiter = rateLimit({
    windowMs: config.demoCreateSessionWindowMs ?? 15 * 60 * 1000,
    max: config.demoCreateSessionLimitPerIp ?? 5,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: rateLimitKey,
    validate: rateLimitValidate,
    handler: (_req, res) =>
      sendError(res, 429, "RATE_LIMIT_EXCEEDED", "Too many demo sessions created from this IP; please try again later")
  });

  const BALANCE_STATUSES = new Set(["captured", "refunded"]);
  const balanceRetryCooldownMs = config.balanceRetryCooldownMs ?? 15_000;

  function createMerchantContext(state) {
    const clients = new Set();
    const diffTracker = createDiffTracker();
    let lastSnapshot = { payments: [], balances: null, webhooks: [] };
    let balanceState = null;
    let balanceLastAttemptAt = 0;
    let balanceNeedsRetry = false;
    let pollTimer = null;
    let keepAliveTimer = null;
    let pollInFlight = false;
    let lastSeenBalanceSig = null;
    let lastClientIp = state.clientIp ?? "";
    let authInvalidated = false;

    function computeBalanceSignature(payments) {
      return payments
        .filter((p) => BALANCE_STATUSES.has(p.status))
        .map((p) => `${p.id}:${p.status}`)
        .sort()
        .join("|");
    }

    async function refreshBalance(clientIp = lastClientIp) {
      balanceLastAttemptAt = nowFn();
      try {
        const next = await readBalancesFn({
          paymentsBaseUrl: config.paymentsBaseUrl,
          apiKey: state.apiKey,
          clientIp,
          timeoutMs: config.upstreamTimeoutMs ?? 5000,
          fetchFn
        });
        balanceState = {
          merchantPaise: next.merchantPaise,
          currency: next.currency ?? "INR",
          asOf: next.asOf ?? null,
          unavailable: false
        };
        balanceNeedsRetry = false;
      } catch (err) {
        if (String(err?.message ?? "").includes("HTTP 401")) {
          authInvalidated = true;
          throw err;
        }
        balanceState = {
          merchantPaise: null,
          currency: "INR",
          asOf: null,
          unavailable: true
        };
        balanceNeedsRetry = true;
      }
      return balanceState;
    }

    async function fetchSnapshot({ forceBalanceRefresh = false, clientIp = lastClientIp } = {}) {
      if (clientIp) {
        lastClientIp = clientIp;
      }
      const { merchantId, apiKey } = state;
      const timeout = () => AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000);

      const [paymentsRes, receiverRes] = await Promise.all([
        fetchFn(`${config.paymentsBaseUrl}/v1/payments?limit=100`, {
          headers: buildPaymentsHeaders({ token: apiKey, clientIp: lastClientIp }),
          signal: timeout()
        }),
        fetchFn(`${config.receiverBaseUrl}/events`, { signal: timeout() })
      ]);

      if (paymentsRes.status === 401) {
        authInvalidated = true;
        const err = new Error("payments upstream HTTP 401");
        err.status = 401;
        throw err;
      }
      if (!paymentsRes.ok) {
        throw new Error(`payments upstream HTTP ${paymentsRes.status}`);
      }
      if (!receiverRes.ok) {
        throw new Error(`receiver upstream HTTP ${receiverRes.status}`);
      }

      const paymentsJson = await paymentsRes.json();
      const payments = (paymentsJson?.data ?? []).map(sanitizePayment);
      const receiverJson = await receiverRes.json();
      const normalizedMerchantId = typeof merchantId === "string" ? merchantId.toLowerCase() : "";
      const webhooks = (receiverJson?.events ?? []).filter((e) => {
        const evMerchantId = e?.payload?.merchantId;
        // Strict isolation in both demo mode and multi-merchant login mode.
        if (demoMode || !merchantState) {
          return typeof evMerchantId === "string" && evMerchantId.toLowerCase() === normalizedMerchantId;
        }
        return !evMerchantId || evMerchantId === merchantId;
      });

      const balanceSig = computeBalanceSignature(payments);
      const paymentChanged = lastSeenBalanceSig !== null && balanceSig !== lastSeenBalanceSig;
      const retryDue = balanceNeedsRetry && (nowFn() - balanceLastAttemptAt >= balanceRetryCooldownMs);

      if (forceBalanceRefresh || balanceState === null || paymentChanged || retryDue) {
        await refreshBalance(lastClientIp);
      }
      lastSeenBalanceSig = balanceSig;

      return { payments, balances: balanceState, webhooks };
    }

    function broadcast(messageText) {
      for (const res of clients) {
        try {
          res.write(messageText);
        } catch {
          clients.delete(res);
        }
      }
    }

    async function pollOnce() {
      if (clients.size === 0 || pollInFlight) {
        return;
      }
      pollInFlight = true;
      try {
        const snapshot = await fetchSnapshot();
        lastSnapshot = snapshot;
        const changes = diffTracker.diffSnapshot(snapshot);
        for (const item of changes) {
          broadcast(formatSseMessage(item.event, item.data));
        }
      } catch (err) {
        if (err?.status === 401 || authInvalidated) {
          if (state.onAuthInvalidated) {
            state.onAuthInvalidated();
          } else {
            close();
          }
        }
        // Do not log upstream bodies or secrets
      } finally {
        pollInFlight = false;
      }
    }

    function startTimersIfNeeded() {
      if (!pollTimer) {
        pollTimer = setInterval(() => {
          void pollOnce();
        }, config.pollIntervalMs ?? 3000);
      }
      if (!keepAliveTimer) {
        keepAliveTimer = setInterval(() => {
          broadcast(": keep-alive\n\n");
        }, config.keepAliveMs ?? 15_000);
      }
    }

    function stopTimersIfIdle() {
      if (clients.size === 0) {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (keepAliveTimer) {
          clearInterval(keepAliveTimer);
          keepAliveTimer = null;
        }
      }
    }

    function close() {
      for (const res of clients) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      clients.clear();
      stopTimersIfIdle();
    }

    return {
      merchantId: state.merchantId,
      apiKey: state.apiKey,
      setClientIp: (ip) => { if (ip) lastClientIp = ip; },
      getClientIp: () => lastClientIp,
      clients,
      fetchSnapshot,
      pollOnce,
      startTimersIfNeeded,
      stopTimersIfIdle,
      close,
      getLastSnapshot: () => lastSnapshot,
      setLastSnapshot: (s) => { lastSnapshot = s; },
      getClientCount: () => clients.size,
      hasActiveTimers: () => Boolean(pollTimer || keepAliveTimer),
      isAuthInvalidated: () => authInvalidated
    };
  }

  // Legacy single-merchant context is only used when tests explicitly inject merchantState.
  const defaultContext = !demoMode && merchantState ? createMerchantContext(merchantState) : null;
  const authSessionsByHash = new Map();
  const webhookRegistrar = !demoMode
    ? createMerchantWebhookRegistrar({ config, fetchFn })
    : null;
  const demoManager = demoMode
    ? createDemoSessionManager({
        config,
        createContextFn: createMerchantContext,
        bootstrapFn: demoBootstrapFn,
        cleanupFn: demoCleanupFn,
        fetchFn,
        nowFn
      })
    : null;

  if (demoManager) {
    demoManager.startCleanupTimer();
  }

  function evictAuthSessionByHash(tokenHash) {
    const entry = authSessionsByHash.get(tokenHash);
    if (!entry) return;
    authSessionsByHash.delete(tokenHash);
    entry.context.close();
  }

  function clearAuthCookie(res) {
    res.setHeader(
      "Set-Cookie",
      formatStrictSessionCookie(SESSION_COOKIE_NAME, "", 0, { secure: cookieSecure })
    );
  }

  function registerAuthSession(rawToken, profile, clientIp) {
    const tokenHash = hashSessionToken(rawToken);
    const existing = authSessionsByHash.get(tokenHash);
    if (existing) {
      existing.context.setClientIp(clientIp);
      existing.profile = profile;
      return existing;
    }
    const context = createMerchantContext({
      merchantId: profile.merchantId,
      apiKey: rawToken,
      clientIp,
      onAuthInvalidated: () => evictAuthSessionByHash(tokenHash)
    });
    const entry = { tokenHash, rawToken, profile, context };
    authSessionsByHash.set(tokenHash, entry);
    return entry;
  }

  function handleUpstreamAuthFailure(res, session) {
    if (session?.tokenHash) {
      evictAuthSessionByHash(session.tokenHash);
      clearAuthCookie(res);
      return sendError(res, 401, "AUTH_REQUIRED", "Your session ended. Please sign in again.");
    }
    if (demoMode) {
      return sendError(res, 401, "DEMO_SESSION_REQUIRED", "Start a demo session to continue");
    }
    return sendError(res, 401, "AUTH_REQUIRED", "Please sign in to continue");
  }

  async function resolveContext(req, res) {
    if (demoMode) {
      const session = demoManager.getActiveSessionFromCookieHeader(req.headers.cookie);
      if (!session) {
        sendError(res, 401, "DEMO_SESSION_REQUIRED", "Start a demo session to continue");
        return null;
      }
      return { context: session.context, session, clientIp: resolveClientIp(req), isAuthSession: false };
    }

    if (defaultContext) {
      return { context: defaultContext, session: null, clientIp: resolveClientIp(req), isAuthSession: false };
    }

    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
      sendError(res, 401, "AUTH_REQUIRED", "Please sign in to continue");
      return null;
    }

    const clientIp = resolveClientIp(req);
    const tokenHash = hashSessionToken(rawToken);
    let entry = authSessionsByHash.get(tokenHash);
    if (entry && !entry.context.isAuthInvalidated()) {
      entry.context.setClientIp(clientIp);
      return { context: entry.context, session: entry, clientIp, isAuthSession: true };
    }

    // Hydrate from Rays (e.g. after dashboard restart) or verify session is still valid.
    try {
      const meRes = await fetchFn(`${config.paymentsBaseUrl}/v1/auth/me`, {
        headers: buildPaymentsHeaders({ token: rawToken, clientIp }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });
      if (meRes.status !== 200) {
        evictAuthSessionByHash(tokenHash);
        clearAuthCookie(res);
        sendError(res, 401, "AUTH_REQUIRED", "Your session ended. Please sign in again.");
        return null;
      }
      const me = await meRes.json();
      entry = registerAuthSession(rawToken, me, clientIp);
      return { context: entry.context, session: entry, clientIp, isAuthSession: true };
    } catch {
      sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
      return null;
    }
  }

  function close() {
    if (defaultContext) {
      defaultContext.close();
    }
    for (const entry of authSessionsByHash.values()) {
      entry.context.close();
    }
    authSessionsByHash.clear();
    if (demoManager) {
      demoManager.closeAll();
    }
  }

  app.get("/health", (_req, res) => {
    res.status(200).json({ status: "UP", service: "rayspay-dashboard", demoMode });
  });

  app.get("/api/auth/session", authSessionLimiter, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (demoMode) {
      return res.status(200).json({ demoMode: true, active: false, signupEnabled: false });
    }
    if (defaultContext) {
      return res.status(200).json({ demoMode: false, active: true, signupEnabled: Boolean(config.signupEnabled) });
    }
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
      return res.status(200).json({
        demoMode: false,
        active: false,
        signupEnabled: Boolean(config.signupEnabled)
      });
    }
    const clientIp = resolveClientIp(req);
    const tokenHash = hashSessionToken(rawToken);
    try {
      const meRes = await fetchFn(`${config.paymentsBaseUrl}/v1/auth/me`, {
        headers: buildPaymentsHeaders({ token: rawToken, clientIp }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });
      if (meRes.status !== 200) {
        evictAuthSessionByHash(tokenHash);
        clearAuthCookie(res);
        return res.status(200).json({
          demoMode: false,
          active: false,
          signupEnabled: Boolean(config.signupEnabled)
        });
      }
      const me = await meRes.json();
      registerAuthSession(rawToken, me, clientIp);
      return res.status(200).json({
        demoMode: false,
        active: true,
        signupEnabled: Boolean(config.signupEnabled),
        merchantId: me.merchantId,
        name: me.name,
        displayName: me.displayName ?? me.name,
        email: me.email ?? null,
        expiresAt: me.expiresAt ?? null
      });
    } catch {
      return sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
    }
  });

  app.post("/api/auth/signup", postLimiter, express.json({ limit: "8kb" }), async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (demoMode) {
      return sendError(res, 404, "NOT_FOUND", "Signup is unavailable in demo mode");
    }
    if (!config.signupEnabled) {
      return sendError(res, 403, "SIGNUP_DISABLED", "Public merchant signup is disabled");
    }
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      return sendError(res, 400, "INVALID_REQUEST", "Request body must be a JSON object");
    }
    const clientIp = resolveClientIp(req);
    try {
      const upstream = await fetchFn(`${config.paymentsBaseUrl}/v1/auth/signup`, {
        method: "POST",
        headers: buildPaymentsHeaders({
          clientIp,
          extra: { "Content-Type": "application/json" }
        }),
        body: JSON.stringify({
          businessName: req.body.businessName,
          email: req.body.email,
          password: req.body.password
        }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });
      const json = await upstream.json().catch(() => null);
      if (upstream.status === 429) {
        return forwardRateLimit(upstream, res);
      }
      if (upstream.status !== 201) {
        return sendError(
          res,
          upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502,
          json?.code ?? "UPSTREAM_ERROR",
          json?.message ?? "Could not create account"
        );
      }
      const rawToken = json?.sessionToken;
      if (typeof rawToken !== "string" || !json?.merchantId) {
        return sendError(res, 502, "UPSTREAM_ERROR", "Invalid signup response");
      }
      let webhookReady = false;
      try {
        await webhookRegistrar.ensureRegistered({
          merchantId: json.merchantId,
          sessionToken: rawToken,
          clientIp
        });
        webhookReady = true;
      } catch {
        webhookReady = false;
      }
      registerAuthSession(rawToken, {
        merchantId: json.merchantId,
        name: json.businessName,
        displayName: json.businessName,
        email: json.email,
        expiresAt: json.expiresAt ?? null
      }, clientIp);
      res.setHeader(
        "Set-Cookie",
        formatStrictSessionCookie(SESSION_COOKIE_NAME, rawToken, config.sessionCookieMaxAgeSeconds ?? 86_400, {
          secure: cookieSecure
        })
      );
      return res.status(201).json({
        active: true,
        merchantId: json.merchantId,
        name: json.businessName,
        displayName: json.businessName,
        email: json.email,
        expiresAt: json.expiresAt ?? null,
        webhookReady
      });
    } catch {
      return sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
    }
  });

  app.post("/api/auth/login", postLimiter, express.json({ limit: "8kb" }), async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (demoMode) {
      return sendError(res, 404, "NOT_FOUND", "Login is unavailable in demo mode");
    }
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      return sendError(res, 400, "INVALID_REQUEST", "Request body must be a JSON object");
    }
    const clientIp = resolveClientIp(req);
    try {
      const upstream = await fetchFn(`${config.paymentsBaseUrl}/v1/auth/login`, {
        method: "POST",
        headers: buildPaymentsHeaders({
          clientIp,
          extra: { "Content-Type": "application/json" }
        }),
        body: JSON.stringify({
          email: req.body.email,
          password: req.body.password
        }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });
      const json = await upstream.json().catch(() => null);
      if (upstream.status === 429) {
        return forwardRateLimit(upstream, res);
      }
      if (upstream.status !== 200) {
        return sendError(
          res,
          upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502,
          json?.code ?? "UPSTREAM_ERROR",
          json?.message ?? "Invalid email or password"
        );
      }
      const rawToken = json?.sessionToken;
      if (typeof rawToken !== "string" || !json?.merchantId) {
        return sendError(res, 502, "UPSTREAM_ERROR", "Invalid login response");
      }
      let webhookReady = false;
      try {
        await webhookRegistrar.ensureRegistered({
          merchantId: json.merchantId,
          sessionToken: rawToken,
          clientIp
        });
        webhookReady = true;
      } catch {
        webhookReady = false;
      }
      registerAuthSession(rawToken, {
        merchantId: json.merchantId,
        name: json.businessName,
        displayName: json.businessName,
        email: json.email,
        expiresAt: json.expiresAt ?? null
      }, clientIp);
      res.setHeader(
        "Set-Cookie",
        formatStrictSessionCookie(SESSION_COOKIE_NAME, rawToken, config.sessionCookieMaxAgeSeconds ?? 86_400, {
          secure: cookieSecure
        })
      );
      return res.status(200).json({
        active: true,
        merchantId: json.merchantId,
        name: json.businessName,
        displayName: json.businessName,
        email: json.email,
        expiresAt: json.expiresAt ?? null,
        webhookReady
      });
    } catch {
      return sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
    }
  });

  app.post("/api/auth/logout", postLimiter, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (demoMode) {
      return sendError(res, 404, "NOT_FOUND", "Logout is unavailable in demo mode");
    }
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    const clientIp = resolveClientIp(req);
    if (rawToken) {
      const tokenHash = hashSessionToken(rawToken);
      evictAuthSessionByHash(tokenHash);
      try {
        await fetchFn(`${config.paymentsBaseUrl}/v1/auth/logout`, {
          method: "POST",
          headers: buildPaymentsHeaders({ token: rawToken, clientIp }),
          signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
        });
      } catch {
        // Still clear local session and cookie
      }
    }
    clearAuthCookie(res);
    return res.status(200).json({ ok: true });
  });

  app.get("/api/demo/session", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!demoMode) {
      return res.status(200).json({ demoMode: false, active: true });
    }
    const session = demoManager.getActiveSessionFromCookieHeader(req.headers.cookie);
    if (!session) {
      return res.status(200).json({
        demoMode: true,
        active: false,
        limits: {
          maxPayments: maxPaymentsPerSession,
          maxAmountRupees: maxRupees,
          sessionTtlMinutes: Math.max(1, Math.round(sessionTtlMs / 60_000)),
          maxActiveSessions: config.demoMaxActiveSessions ?? 20
        }
      });
    }
    return res.status(200).json(demoManager.serializeSession(session));
  });

  app.post("/api/demo/start", demoCreateLimiter, express.json({ limit: "4kb" }), async (req, res) => {
    if (!demoMode) {
      return sendError(res, 404, "NOT_FOUND", "Demo sessions are disabled");
    }
    if (req.body !== undefined && req.body !== null) {
      if (typeof req.body !== "object" || Array.isArray(req.body) || Object.keys(req.body).length > 0) {
        return sendError(res, 400, "INVALID_REQUEST", "No fields are accepted when starting a demo session");
      }
    }
    // End any previous valid session held by this browser before starting a new one.
    if (req.headers.cookie) {
      await demoManager.endSessionFromCookieHeader(req.headers.cookie).catch(() => false);
    }
    try {
      const { rawToken, session } = await demoManager.createSession();
      const maxAgeSec = Math.max(1, Math.floor(sessionTtlMs / 1000));
      res.setHeader("Set-Cookie", formatSessionCookie(DEMO_COOKIE_NAME, rawToken, maxAgeSec, { secure: cookieSecure }));
      res.setHeader("Cache-Control", "no-store");
      return res.status(201).json(demoManager.serializeSession(session));
    } catch (err) {
      if (err?.code === "DEMO_SESSION_LIMIT_REACHED") {
        return sendError(res, 429, "DEMO_SESSION_LIMIT_REACHED", "Demo is at capacity; please try again shortly");
      }
      return sendError(res, 503, "SERVICE_UNAVAILABLE", "Could not start demo session");
    }
  });

  app.post("/api/demo/end", postLimiter, async (req, res) => {
    if (!demoMode) {
      return sendError(res, 404, "NOT_FOUND", "Demo sessions are disabled");
    }
    await demoManager.endSessionFromCookieHeader(req.headers.cookie).catch(() => false);
    res.setHeader("Set-Cookie", formatSessionCookie(DEMO_COOKIE_NAME, "", 0, { secure: cookieSecure }));
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ ok: true });
  });

  app.post("/api/payments", postLimiter, express.json({ limit: "16kb" }), async (req, res) => {
    const resolved = await resolveContext(req, res);
    if (!resolved) return;
    const { context, session, clientIp, isAuthSession } = resolved;

    const validation = validateCreatePaymentBody(req.body, maxRupees);
    if (!validation.ok) {
      return sendError(res, 400, "INVALID_REQUEST", validation.message);
    }

    if (demoMode && session) {
      if (session.paymentCount >= maxPaymentsPerSession) {
        return sendError(
          res,
          429,
          "DEMO_PAYMENT_LIMIT_REACHED",
          `Demo session limit reached (${maxPaymentsPerSession} payments max)`
        );
      }
      session.paymentCount += 1;
    }

    let createdPaymentId = null;
    try {
      const createRes = await fetchFn(`${config.paymentsBaseUrl}/v1/payments`, {
        method: "POST",
        headers: buildPaymentsHeaders({
          token: context.apiKey,
          clientIp,
          extra: {
            "Content-Type": "application/json",
            "Idempotency-Key": randomUUID()
          }
        }),
        body: JSON.stringify({
          amountPaise: validation.amountPaise,
          currency: "INR"
        }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });

      if (createRes.status === 401 && isAuthSession) {
        return handleUpstreamAuthFailure(res, session);
      }
      if (createRes.status === 429) {
        if (demoMode && session) session.paymentCount = Math.max(0, session.paymentCount - 1);
        return forwardRateLimit(createRes, res);
      }
      if (createRes.status !== 201) {
        if (demoMode && session) session.paymentCount = Math.max(0, session.paymentCount - 1);
        return sendError(res, 502, "UPSTREAM_ERROR", "Could not create payment");
      }
      const created = sanitizePayment(await createRes.json());
      createdPaymentId = created.id;

      const confirmRes = await fetchFn(`${config.paymentsBaseUrl}/v1/payments/${created.id}/confirm`, {
        method: "POST",
        headers: buildPaymentsHeaders({
          token: context.apiKey,
          clientIp,
          extra: {
            "Content-Type": "application/json",
            "Idempotency-Key": randomUUID()
          }
        }),
        body: JSON.stringify({ testScenario: validation.scenario }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });

      if (confirmRes.status === 401 && isAuthSession) {
        return handleUpstreamAuthFailure(res, session);
      }
      if (confirmRes.status === 429) {
        return forwardRateLimit(confirmRes, res);
      }
      if (confirmRes.status !== 202) {
        return sendError(res, 502, "UPSTREAM_ERROR", "Payment created but authorization request failed");
      }

      return res.status(201).json({
        ...created,
        scenario: validation.scenario,
        ...(demoMode && session ? { paymentCount: session.paymentCount, maxPayments: maxPaymentsPerSession } : {})
      });
    } catch {
      if (demoMode && session && !createdPaymentId) {
        session.paymentCount = Math.max(0, session.paymentCount - 1);
      }
      return sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
    }
  });

  app.post("/api/checkout/sessions", postLimiter, express.json({ limit: "16kb" }), async (req, res) => {
    const resolved = await resolveContext(req, res);
    if (!resolved) return;
    const { context, session, clientIp, isAuthSession } = resolved;

    const validation = validateCreateCheckoutBody(req.body, maxRupees);
    if (!validation.ok) {
      return sendError(res, 400, "INVALID_REQUEST", validation.message);
    }

    if (demoMode && session) {
      if (session.paymentCount >= maxPaymentsPerSession) {
        return sendError(
          res,
          429,
          "DEMO_PAYMENT_LIMIT_REACHED",
          `Demo session limit reached (${maxPaymentsPerSession} payments max)`
        );
      }
      session.paymentCount += 1;
    }

    try {
      const upstream = await fetchFn(`${config.paymentsBaseUrl}/v1/checkout/sessions`, {
        method: "POST",
        headers: buildPaymentsHeaders({
          token: context.apiKey,
          clientIp,
          extra: {
            "Content-Type": "application/json",
            "Idempotency-Key": randomUUID()
          }
        }),
        body: JSON.stringify({
          amount: validation.amountPaise,
          currency: "INR",
          fee_payer: validation.feePayer
        }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });

      if (upstream.status === 401 && isAuthSession) {
        return handleUpstreamAuthFailure(res, session);
      }
      if (upstream.status === 429) {
        if (demoMode && session) session.paymentCount = Math.max(0, session.paymentCount - 1);
        return forwardRateLimit(upstream, res);
      }
      if (upstream.status !== 201) {
        if (demoMode && session) session.paymentCount = Math.max(0, session.paymentCount - 1);
        return sendError(res, 502, "UPSTREAM_ERROR", "Could not create checkout session");
      }

      const json = await upstream.json();
      if (!isSafeHttpUrl(json?.url)) {
        if (demoMode && session) session.paymentCount = Math.max(0, session.paymentCount - 1);
        return sendError(res, 502, "UPSTREAM_ERROR", "Invalid checkout URL returned");
      }

      return res.status(201).json({
        id: json.id,
        url: json.url,
        expiresAt: json.expiresAt ?? null,
        amountPaise: validation.amountPaise,
        feePayer: validation.feePayer,
        ...(demoMode && session ? { paymentCount: session.paymentCount, maxPayments: maxPaymentsPerSession } : {})
      });
    } catch {
      if (demoMode && session) session.paymentCount = Math.max(0, session.paymentCount - 1);
      return sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
    }
  });

  function sanitizePaymentLink(raw) {
    return {
      id: raw.id,
      publicId: raw.public_id ?? raw.publicId ?? null,
      url: isSafeHttpUrl(raw.url) ? raw.url : null,
      amountPaise: Number(raw.amount ?? 0),
      currency: raw.currency ?? "INR",
      description: typeof raw.description === "string" ? raw.description : "",
      feePayer: raw.fee_payer === "customer" ? "customer" : "merchant",
      status: typeof raw.status === "string" ? raw.status : "active",
      expiresAt: raw.expires_at ?? null,
      deactivatedAt: raw.deactivated_at ?? null,
      paidPaymentId: raw.paid_payment_id ?? null,
      createdAt: raw.created_at ?? null
    };
  }

  function validateCreatePaymentLinkBody(body, maxAmountRupees) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return { ok: false, message: "Request body must be a JSON object" };
    }
    const allowedKeys = new Set(["amountRupees", "description", "feePayer", "expiresAt"]);
    for (const key of Object.keys(body)) {
      if (!allowedKeys.has(key)) {
        return { ok: false, message: "Unknown field in request body" };
      }
    }
    const { amountRupees, description, feePayer = "merchant", expiresAt = null } = body;
    if (typeof amountRupees !== "number" || !Number.isInteger(amountRupees)) {
      return { ok: false, message: "amountRupees must be an integer" };
    }
    if (amountRupees < MIN_RUPEES || amountRupees > maxAmountRupees) {
      return { ok: false, message: `amountRupees must be between ${MIN_RUPEES} and ${maxAmountRupees}` };
    }
    if (typeof description !== "string") {
      return { ok: false, message: "description is required" };
    }
    const trimmedDesc = description.trim();
    if (trimmedDesc.length < 1 || trimmedDesc.length > 255) {
      return { ok: false, message: "description must be between 1 and 255 characters" };
    }
    if (typeof feePayer !== "string" || !ALLOWED_FEE_PAYERS.has(feePayer)) {
      return { ok: false, message: "feePayer must be merchant or customer" };
    }
    let normalizedExpiresAt = null;
    if (expiresAt !== null && expiresAt !== undefined && String(expiresAt).trim() !== "") {
      const parsed = new Date(String(expiresAt).trim());
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= nowFn()) {
        return { ok: false, message: "expiresAt must be a valid future timestamp" };
      }
      if (parsed.getTime() > nowFn() + 365 * 24 * 60 * 60 * 1000) {
        return { ok: false, message: "expiresAt cannot be more than 365 days in the future" };
      }
      normalizedExpiresAt = parsed.toISOString();
    }
    return {
      ok: true,
      amountPaise: amountRupees * 100,
      description: trimmedDesc,
      feePayer,
      expiresAt: normalizedExpiresAt
    };
  }

  app.get("/api/payment-links", authSessionLimiter, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const resolved = await resolveContext(req, res);
    if (!resolved) return;
    const { context, session, clientIp, isAuthSession } = resolved;
    try {
      const upstream = await fetchFn(`${config.paymentsBaseUrl}/v1/payment-links?limit=100`, {
        headers: buildPaymentsHeaders({ token: context.apiKey, clientIp }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });
      if (upstream.status === 401 && isAuthSession) {
        return handleUpstreamAuthFailure(res, session);
      }
      if (upstream.status === 429) {
        return forwardRateLimit(upstream, res);
      }
      if (!upstream.ok) {
        return sendError(res, 502, "UPSTREAM_ERROR", "Could not load payment links");
      }
      const json = await upstream.json();
      const rows = Array.isArray(json?.data) ? json.data : [];
      return res.status(200).json({
        data: rows.map(sanitizePaymentLink),
        ...(demoMode && session
          ? {
              paymentLinkCount: Math.max(session.paymentLinkCount ?? 0, rows.length),
              maxPaymentLinks: maxPaymentLinksPerSession,
              maxAmountRupees: maxRupees
            }
          : {})
      });
    } catch {
      return sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
    }
  });

  app.post("/api/payment-links", postLimiter, express.json({ limit: "16kb" }), async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const resolved = await resolveContext(req, res);
    if (!resolved) return;
    const { context, session, clientIp, isAuthSession } = resolved;

    const validation = validateCreatePaymentLinkBody(req.body, maxRupees);
    if (!validation.ok) {
      return sendError(res, 400, "INVALID_REQUEST", validation.message);
    }

    if (demoMode && session) {
      const current = session.paymentLinkCount ?? 0;
      if (current >= maxPaymentLinksPerSession) {
        return sendError(
          res,
          429,
          "DEMO_PAYMENT_LINK_LIMIT_REACHED",
          `Demo session limit reached (${maxPaymentLinksPerSession} payment links max)`
        );
      }
      session.paymentLinkCount = current + 1;
    }

    try {
      const payload = {
        amount: validation.amountPaise,
        currency: "INR",
        description: validation.description,
        fee_payer: validation.feePayer,
        ...(validation.expiresAt ? { expires_at: validation.expiresAt } : {})
      };
      const upstream = await fetchFn(`${config.paymentsBaseUrl}/v1/payment-links`, {
        method: "POST",
        headers: buildPaymentsHeaders({
          token: context.apiKey,
          clientIp,
          extra: { "Content-Type": "application/json" }
        }),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });
      if (upstream.status === 401 && isAuthSession) {
        return handleUpstreamAuthFailure(res, session);
      }
      if (upstream.status === 429) {
        if (demoMode && session) session.paymentLinkCount = Math.max(0, (session.paymentLinkCount ?? 1) - 1);
        return forwardRateLimit(upstream, res);
      }
      if (upstream.status !== 201) {
        if (demoMode && session) session.paymentLinkCount = Math.max(0, (session.paymentLinkCount ?? 1) - 1);
        const errJson = await upstream.json().catch(() => null);
        return sendError(
          res,
          upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502,
          errJson?.code ?? "UPSTREAM_ERROR",
          errJson?.message ?? "Could not create payment link"
        );
      }
      const created = sanitizePaymentLink(await upstream.json());
      if (!created.url) {
        if (demoMode && session) session.paymentLinkCount = Math.max(0, (session.paymentLinkCount ?? 1) - 1);
        return sendError(res, 502, "UPSTREAM_ERROR", "Invalid payment link URL returned");
      }
      return res.status(201).json({
        ...created,
        ...(demoMode && session
          ? { paymentLinkCount: session.paymentLinkCount, maxPaymentLinks: maxPaymentLinksPerSession }
          : {})
      });
    } catch {
      if (demoMode && session) session.paymentLinkCount = Math.max(0, (session.paymentLinkCount ?? 1) - 1);
      return sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
    }
  });

  app.post("/api/payment-links/:id/deactivate", postLimiter, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const resolved = await resolveContext(req, res);
    if (!resolved) return;
    const { context, session, clientIp, isAuthSession } = resolved;
    const linkId = String(req.params.id ?? "").trim();
    if (!UUID_RE.test(linkId)) {
      return sendError(res, 400, "INVALID_REQUEST", "Invalid payment link ID");
    }
    try {
      const upstream = await fetchFn(
        `${config.paymentsBaseUrl}/v1/payment-links/${encodeURIComponent(linkId)}/deactivate`,
        {
          method: "POST",
          headers: buildPaymentsHeaders({ token: context.apiKey, clientIp }),
          signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
        }
      );
      if (upstream.status === 401 && isAuthSession) {
        return handleUpstreamAuthFailure(res, session);
      }
      if (upstream.status === 429) {
        return forwardRateLimit(upstream, res);
      }
      if (upstream.status === 404) {
        return sendError(res, 404, "NOT_FOUND", "Payment link not found");
      }
      if (upstream.status === 409) {
        const errJson = await upstream.json().catch(() => null);
        return sendError(
          res,
          409,
          errJson?.code ?? "PAYMENT_LINK_ALREADY_PAID",
          errJson?.message ?? "This payment link has already been paid and cannot be deactivated"
        );
      }
      if (!upstream.ok) {
        return sendError(res, 502, "UPSTREAM_ERROR", "Could not deactivate payment link");
      }
      return res.status(200).json(sanitizePaymentLink(await upstream.json()));
    } catch {
      return sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
    }
  });

  app.post("/api/payments/:id/capture", postLimiter, async (req, res) => {
    const resolved = await resolveContext(req, res);
    if (!resolved) return;
    const { context, session, clientIp, isAuthSession } = resolved;

    const { id } = req.params;
    if (!isValidUuid(id)) {
      return sendError(res, 400, "INVALID_ID", "Payment id must be a valid UUID");
    }

    try {
      const upstream = await fetchFn(`${config.paymentsBaseUrl}/v1/payments/${id}/capture`, {
        method: "POST",
        headers: buildPaymentsHeaders({
          token: context.apiKey,
          clientIp,
          extra: { "Idempotency-Key": randomUUID() }
        }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });

      if (upstream.status === 401 && isAuthSession) {
        return handleUpstreamAuthFailure(res, session);
      }
      if (upstream.status === 429) {
        return forwardRateLimit(upstream, res);
      }
      if (upstream.status === 404) {
        return sendError(res, 404, "NOT_FOUND", "Payment not found");
      }
      if (upstream.status === 409) {
        return sendError(res, 409, "INVALID_PAYMENT_STATE", "Payment cannot be captured in its current state");
      }
      if (upstream.status !== 200) {
        return sendError(res, 502, "UPSTREAM_ERROR", "Could not capture payment");
      }

      const json = await upstream.json();
      void context.pollOnce();
      return res.status(200).json({
        id: json.id,
        status: json.status,
        amountPaise: json.amountPaise,
        feePaise: json.feePaise,
        netPaise: json.netPaise,
        currency: json.currency,
        updatedAt: json.updatedAt
      });
    } catch {
      return sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
    }
  });

  app.post("/api/payments/:id/refund", postLimiter, async (req, res) => {
    const resolved = await resolveContext(req, res);
    if (!resolved) return;
    const { context, session, clientIp, isAuthSession } = resolved;

    const { id } = req.params;
    if (!isValidUuid(id)) {
      return sendError(res, 400, "INVALID_ID", "Payment id must be a valid UUID");
    }

    try {
      const upstream = await fetchFn(`${config.paymentsBaseUrl}/v1/payments/${id}/refunds`, {
        method: "POST",
        headers: buildPaymentsHeaders({
          token: context.apiKey,
          clientIp,
          extra: { "Idempotency-Key": randomUUID() }
        }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });

      if (upstream.status === 401 && isAuthSession) {
        return handleUpstreamAuthFailure(res, session);
      }
      if (upstream.status === 429) {
        return forwardRateLimit(upstream, res);
      }
      if (upstream.status === 404) {
        return sendError(res, 404, "NOT_FOUND", "Payment not found");
      }
      if (upstream.status === 409) {
        return sendError(res, 409, "INVALID_PAYMENT_STATE", "Payment cannot be refunded in its current state");
      }
      if (upstream.status !== 201) {
        return sendError(res, 502, "UPSTREAM_ERROR", "Could not refund payment");
      }

      const json = await upstream.json();
      void context.pollOnce();
      return res.status(200).json({
        id: json.id,
        status: json.status,
        amountPaise: json.amountPaise,
        currency: json.currency,
        updatedAt: json.updatedAt
      });
    } catch {
      return sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
    }
  });

  app.get("/api/stream", sseLimiter, async (req, res) => {
    const resolved = await resolveContext(req, res);
    if (!resolved) return;
    const { context, session, clientIp, isAuthSession } = resolved;

    const maxClients = config.maxSseClients ?? 20;
    const totalClients = context.getClientCount();
    if (totalClients >= maxClients) {
      return sendError(res, 429, "TOO_MANY_CLIENTS", "Too many active stream connections");
    }

    // For normal-mode auth sessions, verify with Rays before flushing SSE headers
    // so expired, revoked, or disabled sessions return a clean 401 and clear the cookie.
    if (isAuthSession) {
      try {
        const meRes = await fetchFn(`${config.paymentsBaseUrl}/v1/auth/me`, {
          headers: buildPaymentsHeaders({ token: context.apiKey, clientIp }),
          signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
        });
        if (meRes.status !== 200) {
          return handleUpstreamAuthFailure(res, session);
        }
      } catch {
        return sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
      }
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    context.clients.add(res);
    context.startTimersIfNeeded();

    const cleanup = () => {
      context.clients.delete(res);
      context.stopTimersIfIdle();
    };
    req.on("close", cleanup);

    // Fetch initial state for this client only; do NOT consume the shared diffTracker
    // so already-connected clients never miss a diff on the next poll cycle.
    let initialSnapshot = context.getLastSnapshot();
    try {
      initialSnapshot = await context.fetchSnapshot({ clientIp });
      context.setLastSnapshot(initialSnapshot);
    } catch (err) {
      if (isAuthSession && (err?.status === 401 || context.isAuthInvalidated())) {
        cleanup();
        session?.tokenHash && evictAuthSessionByHash(session.tokenHash);
        return;
      }
      // Fall back to last cached snapshot
    }

    if (res.writableEnded || res.destroyed || !context.clients.has(res)) {
      cleanup();
      return;
    }

    for (const p of initialSnapshot.payments) {
      res.write(formatSseMessage("payment_status", p));
    }
    if (initialSnapshot.balances) {
      res.write(formatSseMessage("balances", initialSnapshot.balances));
    }
    for (const w of initialSnapshot.webhooks) {
      res.write(formatSseMessage("webhook_received", sanitizeWebhook(w)));
    }
  });

  if (staticDir) {
    const indexPath = path.join(staticDir, "index.html");
    const cachedDemoHtml = (() => {
      if (!demoMode) return null;
      try {
        const html = fs.readFileSync(indexPath, "utf8");
        return html.replace(
          "</head>",
          '  <meta name="rayspay-demo-mode" content="true" />\n  </head>'
        );
      } catch {
        return null;
      }
    })();

    const sendIndex = (_req, res) => {
      if (cachedDemoHtml) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        return res.status(200).send(cachedDemoHtml);
      }
      return res.sendFile(indexPath);
    };

    app.get("/", sseLimiter, sendIndex);
    app.get("/index.html", sseLimiter, sendIndex);
    app.use(express.static(staticDir, { index: false }));
    app.get(/^(?!\/api(?:\/|$)|\/health$).*/, sseLimiter, sendIndex);
  }

  app.use((err, _req, res, _next) => {
    if (err && (err.type === "entity.too.large" || err.status === 413)) {
      return sendError(res, 413, "PAYLOAD_TOO_LARGE", "Request body exceeds 16 KB limit");
    }
    if (err && (err.type === "entity.parse.failed" || err.status === 400)) {
      return sendError(res, 400, "INVALID_JSON", "Malformed JSON request body");
    }
    return sendError(res, 500, "INTERNAL_ERROR", "An unexpected internal error occurred");
  });

  return {
    app,
    close,
    pollOnce: () => (defaultContext ? defaultContext.pollOnce() : Promise.resolve()),
    getClientCount: () => (defaultContext ? defaultContext.getClientCount() : 0),
    hasActiveTimers: () => (defaultContext ? defaultContext.hasActiveTimers() : false),
    demoManager
  };
}
