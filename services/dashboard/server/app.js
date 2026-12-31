import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { ALLOWED_SCENARIOS, DEFAULT_ALLOWED_HOSTS } from "./config.js";
import {
  DEMO_COOKIE_NAME,
  createDemoSessionManager,
  formatSessionCookie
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
  const maxRupees = demoMode ? (config.demoMaxAmountRupees ?? 1000) : MAX_RUPEES;
  const maxPaymentsPerSession = config.demoMaxPaymentsPerSession ?? 20;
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

  const postLimiter = rateLimit({
    windowMs: 60_000,
    max: config.rateLimitPerMinute ?? 120,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => sendError(res, 429, "RATE_LIMIT_EXCEEDED", "Too many requests")
  });

  const sseLimiter = rateLimit({
    windowMs: 60_000,
    max: config.rateLimitPerMinute ?? 120,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => sendError(res, 429, "RATE_LIMIT_EXCEEDED", "Too many requests")
  });

  const demoCreateLimiter = rateLimit({
    windowMs: config.demoCreateSessionWindowMs ?? 15 * 60 * 1000,
    max: config.demoCreateSessionLimitPerIp ?? 5,
    standardHeaders: true,
    legacyHeaders: false,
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

    function computeBalanceSignature(payments) {
      return payments
        .filter((p) => BALANCE_STATUSES.has(p.status))
        .map((p) => `${p.id}:${p.status}`)
        .sort()
        .join("|");
    }

    async function refreshBalance() {
      balanceLastAttemptAt = nowFn();
      try {
        const next = await readBalancesFn({
          paymentsBaseUrl: config.paymentsBaseUrl,
          apiKey: state.apiKey,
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
      } catch {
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

    async function fetchSnapshot({ forceBalanceRefresh = false } = {}) {
      const { merchantId, apiKey } = state;
      const timeout = () => AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000);

      const [paymentsRes, receiverRes] = await Promise.all([
        fetchFn(`${config.paymentsBaseUrl}/v1/payments?limit=100`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: timeout()
        }),
        fetchFn(`${config.receiverBaseUrl}/events`, { signal: timeout() })
      ]);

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
        if (demoMode) {
          // Strict isolation in demo mode: drop events missing or mismatching merchantId.
          return typeof evMerchantId === "string" && evMerchantId.toLowerCase() === normalizedMerchantId;
        }
        return !evMerchantId || evMerchantId === merchantId;
      });

      const balanceSig = computeBalanceSignature(payments);
      const paymentChanged = lastSeenBalanceSig !== null && balanceSig !== lastSeenBalanceSig;
      const retryDue = balanceNeedsRetry && (nowFn() - balanceLastAttemptAt >= balanceRetryCooldownMs);

      if (forceBalanceRefresh || balanceState === null || paymentChanged || retryDue) {
        await refreshBalance();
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
      } catch {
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
      clients,
      fetchSnapshot,
      pollOnce,
      startTimersIfNeeded,
      stopTimersIfIdle,
      close,
      getLastSnapshot: () => lastSnapshot,
      setLastSnapshot: (s) => { lastSnapshot = s; },
      getClientCount: () => clients.size,
      hasActiveTimers: () => Boolean(pollTimer || keepAliveTimer)
    };
  }

  const defaultContext = demoMode ? null : createMerchantContext(merchantState);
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

  function resolveContext(req, res) {
    if (!demoMode) {
      return { context: defaultContext, session: null };
    }
    const session = demoManager.getActiveSessionFromCookieHeader(req.headers.cookie);
    if (!session) {
      sendError(res, 401, "DEMO_SESSION_REQUIRED", "Start a demo session to continue");
      return null;
    }
    return { context: session.context, session };
  }

  function close() {
    if (defaultContext) {
      defaultContext.close();
    }
    if (demoManager) {
      demoManager.closeAll();
    }
  }

  app.get("/health", (_req, res) => {
    res.status(200).json({ status: "UP", service: "rayspay-dashboard", demoMode });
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
      res.setHeader("Set-Cookie", formatSessionCookie(DEMO_COOKIE_NAME, rawToken, maxAgeSec));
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
    res.setHeader("Set-Cookie", formatSessionCookie(DEMO_COOKIE_NAME, "", 0));
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ ok: true });
  });

  app.post("/api/payments", postLimiter, express.json({ limit: "16kb" }), async (req, res) => {
    const resolved = resolveContext(req, res);
    if (!resolved) return;
    const { context, session } = resolved;

    const validation = validateCreatePaymentBody(req.body, maxRupees);
    if (!validation.ok) {
      return sendError(res, 400, "INVALID_REQUEST", validation.message);
    }

    if (session) {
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
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${context.apiKey}`,
          "Idempotency-Key": randomUUID()
        },
        body: JSON.stringify({
          amountPaise: validation.amountPaise,
          currency: "INR"
        }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });

      if (createRes.status === 429) {
        if (session) session.paymentCount = Math.max(0, session.paymentCount - 1);
        return forwardRateLimit(createRes, res);
      }
      if (createRes.status !== 201) {
        if (session) session.paymentCount = Math.max(0, session.paymentCount - 1);
        return sendError(res, 502, "UPSTREAM_ERROR", "Could not create payment");
      }
      const created = sanitizePayment(await createRes.json());
      createdPaymentId = created.id;

      const confirmRes = await fetchFn(`${config.paymentsBaseUrl}/v1/payments/${created.id}/confirm`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${context.apiKey}`,
          "Idempotency-Key": randomUUID()
        },
        body: JSON.stringify({ testScenario: validation.scenario }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });

      if (confirmRes.status === 429) {
        return forwardRateLimit(confirmRes, res);
      }
      if (confirmRes.status !== 202) {
        return sendError(res, 502, "UPSTREAM_ERROR", "Payment created but authorization request failed");
      }

      return res.status(201).json({
        ...created,
        scenario: validation.scenario,
        ...(session ? { paymentCount: session.paymentCount, maxPayments: maxPaymentsPerSession } : {})
      });
    } catch {
      if (session && !createdPaymentId) {
        session.paymentCount = Math.max(0, session.paymentCount - 1);
      }
      return sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
    }
  });

  app.post("/api/checkout/sessions", postLimiter, express.json({ limit: "16kb" }), async (req, res) => {
    const resolved = resolveContext(req, res);
    if (!resolved) return;
    const { context, session } = resolved;

    const validation = validateCreateCheckoutBody(req.body, maxRupees);
    if (!validation.ok) {
      return sendError(res, 400, "INVALID_REQUEST", validation.message);
    }

    if (session) {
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
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${context.apiKey}`,
          "Idempotency-Key": randomUUID()
        },
        body: JSON.stringify({
          amount: validation.amountPaise,
          currency: "INR",
          fee_payer: validation.feePayer
        }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });

      if (upstream.status === 429) {
        if (session) session.paymentCount = Math.max(0, session.paymentCount - 1);
        return forwardRateLimit(upstream, res);
      }
      if (upstream.status !== 201) {
        if (session) session.paymentCount = Math.max(0, session.paymentCount - 1);
        return sendError(res, 502, "UPSTREAM_ERROR", "Could not create checkout session");
      }

      const json = await upstream.json();
      if (!isSafeHttpUrl(json?.url)) {
        if (session) session.paymentCount = Math.max(0, session.paymentCount - 1);
        return sendError(res, 502, "UPSTREAM_ERROR", "Invalid checkout URL returned");
      }

      return res.status(201).json({
        id: json.id,
        url: json.url,
        expiresAt: json.expiresAt ?? null,
        amountPaise: validation.amountPaise,
        feePayer: validation.feePayer,
        ...(session ? { paymentCount: session.paymentCount, maxPayments: maxPaymentsPerSession } : {})
      });
    } catch {
      if (session) session.paymentCount = Math.max(0, session.paymentCount - 1);
      return sendError(res, 503, "SERVICE_UNAVAILABLE", "Payments service unavailable");
    }
  });

  app.post("/api/payments/:id/capture", postLimiter, async (req, res) => {
    const resolved = resolveContext(req, res);
    if (!resolved) return;
    const { context } = resolved;

    const { id } = req.params;
    if (!isValidUuid(id)) {
      return sendError(res, 400, "INVALID_ID", "Payment id must be a valid UUID");
    }

    try {
      const upstream = await fetchFn(`${config.paymentsBaseUrl}/v1/payments/${id}/capture`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${context.apiKey}`,
          "Idempotency-Key": randomUUID()
        },
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });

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
    const resolved = resolveContext(req, res);
    if (!resolved) return;
    const { context } = resolved;

    const { id } = req.params;
    if (!isValidUuid(id)) {
      return sendError(res, 400, "INVALID_ID", "Payment id must be a valid UUID");
    }

    try {
      const upstream = await fetchFn(`${config.paymentsBaseUrl}/v1/payments/${id}/refunds`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${context.apiKey}`,
          "Idempotency-Key": randomUUID()
        },
        signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 5000)
      });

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
    const resolved = resolveContext(req, res);
    if (!resolved) return;
    const { context } = resolved;

    const maxClients = config.maxSseClients ?? 20;
    const totalClients = demoMode
      ? context.getClientCount()
      : context.getClientCount();
    if (totalClients >= maxClients) {
      return sendError(res, 429, "TOO_MANY_CLIENTS", "Too many active stream connections");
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
      initialSnapshot = await context.fetchSnapshot();
      context.setLastSnapshot(initialSnapshot);
    } catch {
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
