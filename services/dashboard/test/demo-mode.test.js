// @vitest-environment node
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createDashboardApp } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import {
  DEMO_COOKIE_NAME,
  DEMO_MERCHANT_NAME_PREFIX,
  disableLeftoverDemoMerchants,
  hashSessionToken
} from "../server/demo.js";

const ADMIN_TOKEN = "demo-test-admin-token-at-least-24-chars";
const RECV_TOKEN = "demo-test-recv-token-at-least-24-chars";

function makeBaseEnv(overrides = {}) {
  return {
    PAYMENTS_BASE_URL: "http://payments.test:8080",
    RECEIVER_BASE_URL: "http://receiver.test:4001",
    DASHBOARD_WEBHOOK_URL: "http://receiver.test:4001/webhooks",
    PAYMENTS_ADMIN_TOKEN: ADMIN_TOKEN,
    RECEIVER_ADMIN_TOKEN: RECV_TOKEN,
    ...overrides
  };
}

function makeDemoConfig(overrides = {}) {
  return loadConfig(
    makeBaseEnv({
      DEMO_MODE: "true",
      DASHBOARD_POLL_INTERVAL_MS: "60000",
      DASHBOARD_SSE_KEEPALIVE_MS: "60000",
      DEMO_CLEANUP_INTERVAL_MS: "60000",
      DEMO_MAX_ACTIVE_SESSIONS: "20",
      DEMO_MAX_PAYMENTS_PER_SESSION: "20",
      DEMO_MAX_AMOUNT_RUPEES: "1000",
      DEMO_CREATE_SESSION_LIMIT_PER_IP: "10",
      ...overrides
    })
  );
}

function makeMultiTenantUpstream() {
  const merchants = new Map(); // merchantId -> { id, name, apiKey, status, endpointId, payments: [] }
  const keyToMerchant = new Map();
  const webhooks = [];
  const cleanupEvents = [];
  let checkoutUrlOverride = null;

  const bootstrapFn = async ({ name }) => {
    const id = randomUUID();
    const apiKey = `rk_test_${randomUUID().replace(/-/g, "")}`;
    const endpointId = randomUUID();
    const m = { id, name, apiKey, status: "active", endpointId, payments: [], balancePaise: 0 };
    merchants.set(id, m);
    keyToMerchant.set(apiKey, m);
    return { merchantId: id, apiKey, webhookEndpointId: endpointId };
  };

  const cleanupFn = async ({ merchantId, webhookEndpointId }) => {
    cleanupEvents.push({ merchantId, webhookEndpointId });
    const m = merchants.get(merchantId);
    if (m) m.status = "disabled";
    return { webhookDeleted: true, merchantDisabled: true, receiverSecretRemoved: true };
  };

  const fetchFn = async (url, opts = {}) => {
    const auth = opts.headers?.Authorization ?? "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : null;
    const merchant = bearer ? keyToMerchant.get(bearer) : null;

    if (url.endsWith("/v1/payments") && opts.method === "POST") {
      if (!merchant || merchant.status !== "active") return { ok: false, status: 401, json: async () => ({}) };
      const body = JSON.parse(opts.body);
      const p = {
        id: randomUUID(),
        status: "created",
        amountPaise: body.amountPaise,
        currency: "INR",
        merchantReference: null,
        createdAt: new Date().toISOString()
      };
      merchant.payments.push(p);
      return { ok: true, status: 201, json: async () => p };
    }
    if (url.includes("/confirm") && opts.method === "POST") {
      if (!merchant || merchant.status !== "active") return { ok: false, status: 401, json: async () => ({}) };
      return { ok: true, status: 202, json: async () => ({ status: "created" }) };
    }
    if (url.includes("/v1/checkout/sessions") && opts.method === "POST") {
      if (!merchant || merchant.status !== "active") return { ok: false, status: 401, json: async () => ({}) };
      const body = JSON.parse(opts.body);
      const sessionId = randomUUID();
      return {
        ok: true,
        status: 201,
        json: async () => ({
          id: sessionId,
          url: checkoutUrlOverride ?? `http://127.0.0.1:3002/c/${merchant.id}-${sessionId}`,
          expiresAt: new Date(Date.now() + 1800_000).toISOString(),
          amount: body.amount,
          feePayer: body.fee_payer
        })
      };
    }
    if (url.includes("/capture") && opts.method === "POST") {
      if (!merchant) return { ok: false, status: 401, json: async () => ({}) };
      const id = url.split("/").slice(-2, -1)[0];
      const p = merchant.payments.find((x) => x.id === id);
      if (!p) return { ok: false, status: 404, json: async () => ({}) };
      p.status = "captured";
      merchant.balancePaise += Math.round(p.amountPaise * 0.98);
      return {
        ok: true,
        status: 200,
        json: async () => ({ ...p, feePaise: Math.round(p.amountPaise * 0.02), netPaise: Math.round(p.amountPaise * 0.98), updatedAt: new Date().toISOString() })
      };
    }
    if (url.includes("/refunds") && opts.method === "POST") {
      if (!merchant) return { ok: false, status: 401, json: async () => ({}) };
      const id = url.split("/").slice(-2, -1)[0];
      const p = merchant.payments.find((x) => x.id === id);
      if (!p) return { ok: false, status: 404, json: async () => ({}) };
      p.status = "refunded";
      merchant.balancePaise = 0;
      return { ok: true, status: 201, json: async () => ({ ...p, updatedAt: new Date().toISOString() }) };
    }
    if (url.includes("/v1/payments?limit=")) {
      if (!merchant) return { ok: false, status: 401, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ data: merchant.payments }) };
    }
    if (url.endsWith("/events")) {
      return { ok: true, status: 200, json: async () => ({ events: webhooks }) };
    }
    if (url.endsWith("/v1/admin/merchants") && (!opts.method || opts.method === "GET")) {
      return { ok: true, status: 200, json: async () => Array.from(merchants.values()) };
    }
    if (url.endsWith("/disable") && opts.method === "POST") {
      const id = decodeURIComponent(url.split("/").slice(-2, -1)[0]);
      const m = merchants.get(id);
      if (m) m.status = "disabled";
      return { ok: true, status: 200, json: async () => ({ id, status: "disabled" }) };
    }
    if (url.includes("/internal/merchants/") && opts.method === "DELETE") {
      return { ok: true, status: 200, json: async () => ({ ok: true, removed: true }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const readBalancesFn = async ({ apiKey }) => {
    const m = keyToMerchant.get(apiKey);
    if (!m) throw new Error("unauthorized");
    return { merchantPaise: m.balancePaise, currency: "INR", asOf: new Date().toISOString() };
  };

  return {
    merchants,
    webhooks,
    cleanupEvents,
    bootstrapFn,
    cleanupFn,
    fetchFn,
    readBalancesFn,
    setCheckoutUrlOverride: (u) => { checkoutUrlOverride = u; }
  };
}

function openSseWithCookie(url, cookie) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: cookie ? { Cookie: cookie } : {} }, (res) => {
      let buffer = "";
      let ended = false;
      res.on("data", (chunk) => { buffer += chunk.toString("utf8"); });
      res.on("end", () => { ended = true; });
      resolve({
        status: res.statusCode,
        getBuffer: () => buffer,
        isEnded: () => ended,
        close: () => { req.destroy(); res.destroy(); }
      });
    });
    req.on("error", reject);
  });
}

function extractCookiePair(setCookieHeader) {
  const first = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  return first ? first.split(";")[0] : "";
}

describe("DEMO_MODE config and defaults", () => {
  it("defaults DEMO_MODE to false and validates demo env vars strictly", () => {
    const cfg = loadConfig(makeBaseEnv());
    expect(cfg.demoMode).toBe(false);
    expect(cfg.demoSessionTtlMs).toBe(30 * 60 * 1000);
    expect(cfg.demoMaxActiveSessions).toBe(20);
    expect(cfg.demoMaxPaymentsPerSession).toBe(20);
    expect(cfg.demoMaxAmountRupees).toBe(1000);
    expect(cfg.demoCreateSessionLimitPerIp).toBe(5);
    expect(cfg.demoCreateSessionWindowMs).toBe(15 * 60 * 1000);

    expect(() => loadConfig(makeBaseEnv({ DEMO_MODE: "yes" }))).toThrow(/DEMO_MODE/);
    expect(() => loadConfig(makeBaseEnv({ DEMO_MAX_AMOUNT_RUPEES: "100001" }))).toThrow(/DEMO_MAX_AMOUNT_RUPEES/);
  });

  it("keeps normal mode (DEMO_MODE=false) completely unchanged", async () => {
    const up = makeMultiTenantUpstream();
    const normalMerchant = await up.bootstrapFn({ name: "Rayspay Live Dashboard Demo" });
    const cfg = loadConfig(makeBaseEnv());
    const { app, close } = createDashboardApp({
      config: cfg,
      merchantState: normalMerchant,
      fetchFn: up.fetchFn,
      readBalancesFn: up.readBalancesFn
    });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const url = `http://127.0.0.1:${server.address().port}`;
      const info = await (await fetch(`${url}/api/demo/session`)).json();
      expect(info).toEqual({ demoMode: false, active: true });
      expect((await fetch(`${url}/api/demo/start`, { method: "POST" })).status).toBe(404);
      const created = await fetch(`${url}/api/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountRupees: 1500, scenario: "success" })
      });
      expect(created.status).toBe(201);
    } finally {
      close();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("DEMO_MODE two-visitor isolation, limits, expiry, and cleanup", () => {
  let server;
  let closeApp;
  let sseHandles = [];
  let tmpDir = null;

  afterEach(async () => {
    for (const h of sseHandles) h.close();
    sseHandles = [];
    if (closeApp) { closeApp(); closeApp = null; }
    if (server) { await new Promise((resolve) => server.close(resolve)); server = null; }
    if (tmpDir) { fs.rmSync(tmpDir, { recursive: true, force: true }); tmpDir = null; }
  });

  async function boot(configOverrides = {}, nowFn = Date.now) {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayspay-dash-demo-"));
    fs.writeFileSync(
      path.join(tmpDir, "index.html"),
      "<!doctype html><html><head><title>Rayspay</title></head><body><div id='root'></div></body></html>"
    );
    const up = makeMultiTenantUpstream();
    const cfg = makeDemoConfig(configOverrides);
    const built = createDashboardApp({
      config: cfg,
      staticDir: tmpDir,
      fetchFn: up.fetchFn,
      readBalancesFn: up.readBalancesFn,
      demoBootstrapFn: up.bootstrapFn,
      demoCleanupFn: up.cleanupFn,
      nowFn
    });
    closeApp = built.close;
    server = await new Promise((resolve) => {
      const s = built.app.listen(0, "127.0.0.1", () => resolve(s));
    });
    return { url: `http://127.0.0.1:${server.address().port}`, up, demoManager: built.demoManager };
  }

  it("isolates two visitors across payments, capture, refund, checkout, SSE stream, and webhooks", async () => {
    const { url, up } = await boot();

    // Served HTML carries demo-mode meta tag (no inline script)
    const html = await (await fetch(`${url}/`)).text();
    expect(html).toContain('<meta name="rayspay-demo-mode" content="true" />');

    // Unauthenticated API calls are rejected
    expect((await fetch(`${url}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amountRupees: 100, scenario: "success" })
    })).status).toBe(401);
    expect((await fetch(`${url}/api/checkout/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amountRupees: 100 })
    })).status).toBe(401);
    expect((await fetch(`${url}/api/stream`)).status).toBe(401);

    // Browser cannot supply webhook URL or merchantId on start
    const badStart = await fetch(`${url}/api/demo/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ webhookUrl: "https://evil.example/hook" })
    });
    expect(badStart.status).toBe(400);

    // Visitor A & Visitor B start separate sessions
    const resA = await fetch(`${url}/api/demo/start`, { method: "POST" });
    const resB = await fetch(`${url}/api/demo/start`, { method: "POST" });
    expect(resA.status).toBe(201);
    expect(resB.status).toBe(201);

    const setCookieA = resA.headers.get("set-cookie") ?? "";
    expect(setCookieA).toContain("HttpOnly");
    expect(setCookieA).toContain("SameSite=Lax");
    expect(setCookieA).toContain("Path=/");
    expect(setCookieA).not.toContain("; Secure");
    const cookieA = extractCookiePair(setCookieA);
    const cookieB = extractCookiePair(resB.headers.get("set-cookie"));
    const bodyA = await resA.json();
    const bodyB = await resB.json();

    expect(bodyA.merchantId).not.toBe(bodyB.merchantId);
    const rawTokenA = decodeURIComponent(cookieA.split("=")[1]);
    expect(JSON.stringify(bodyA)).not.toContain(rawTokenA);
    expect(JSON.stringify(bodyA)).not.toContain("rk_test_");
    expect(hashSessionToken(rawTokenA)).toMatch(/^[0-9a-f]{64}$/);

    // Visitor A creates payment pA; Visitor B creates payment pB
    const pARes = await fetch(`${url}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ amountRupees: 120, scenario: "success" })
    });
    const pBRes = await fetch(`${url}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieB },
      body: JSON.stringify({ amountRupees: 250, scenario: "success" })
    });
    expect(pARes.status).toBe(201);
    expect(pBRes.status).toBe(201);
    const pA = await pARes.json();
    const pB = await pBRes.json();

    // Cross-visitor capture & refund return 404
    expect((await fetch(`${url}/api/payments/${pB.id}/capture`, { method: "POST", headers: { Cookie: cookieA } })).status).toBe(404);
    expect((await fetch(`${url}/api/payments/${pB.id}/refund`, { method: "POST", headers: { Cookie: cookieA } })).status).toBe(404);

    // Hosted checkout scoped per visitor & rejects unsafe URL schemes
    const chkA = await fetch(`${url}/api/checkout/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ amountRupees: 150, feePayer: "customer" })
    });
    const chkB = await fetch(`${url}/api/checkout/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieB },
      body: JSON.stringify({ amountRupees: 200, feePayer: "merchant" })
    });
    expect(chkA.status).toBe(201);
    expect(chkB.status).toBe(201);
    expect((await chkA.json()).url).toContain(bodyA.merchantId);
    expect((await chkB.json()).url).toContain(bodyB.merchantId);

    up.setCheckoutUrlOverride("javascript:alert(1)");
    const badChk = await fetch(`${url}/api/checkout/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ amountRupees: 100 })
    });
    expect(badChk.status).toBe(502);
    up.setCheckoutUrlOverride(null);

    // Push webhooks for A, B, and one missing merchantId (MUST be dropped for both!)
    up.webhooks.push(
      { eventId: "wh-a", eventType: "payment.created", signatureVerified: true, receivedAt: "t1", payload: { merchantId: bodyA.merchantId, paymentId: pA.id } },
      { eventId: "wh-b", eventType: "payment.created", signatureVerified: true, receivedAt: "t2", payload: { merchantId: bodyB.merchantId, paymentId: pB.id } },
      { eventId: "wh-none", eventType: "payment.created", signatureVerified: true, receivedAt: "t3", payload: { paymentId: "orphan" } }
    );

    const sseA = await openSseWithCookie(`${url}/api/stream`, cookieA);
    const sseB = await openSseWithCookie(`${url}/api/stream`, cookieB);
    sseHandles.push(sseA, sseB);
    await new Promise((r) => setTimeout(r, 150));

    const bufA = sseA.getBuffer();
    const bufB = sseB.getBuffer();
    expect(bufA).toContain(pA.id);
    expect(bufA).toContain("wh-a");
    expect(bufA).not.toContain(pB.id);
    expect(bufA).not.toContain("wh-b");
    expect(bufA).not.toContain("wh-none");

    expect(bufB).toContain(pB.id);
    expect(bufB).toContain("wh-b");
    expect(bufB).not.toContain(pA.id);
    expect(bufB).not.toContain("wh-a");
    expect(bufB).not.toContain("wh-none");
  });

  it("enforces max amount, max payments per session, max active sessions, and per-IP creation limit", async () => {
    const { url } = await boot({
      DEMO_MAX_ACTIVE_SESSIONS: "2",
      DEMO_MAX_PAYMENTS_PER_SESSION: "2",
      DEMO_MAX_AMOUNT_RUPEES: "500",
      DEMO_CREATE_SESSION_LIMIT_PER_IP: "3"
    });

    const s1 = await fetch(`${url}/api/demo/start`, { method: "POST" });
    const s2 = await fetch(`${url}/api/demo/start`, { method: "POST" });
    expect(s1.status).toBe(201);
    expect(s2.status).toBe(201);
    const cookie1 = extractCookiePair(s1.headers.get("set-cookie"));

    // 3rd active session hits max active sessions (2)
    const s3 = await fetch(`${url}/api/demo/start`, { method: "POST" });
    expect(s3.status).toBe(429);
    expect((await s3.json()).code).toBe("DEMO_SESSION_LIMIT_REACHED");

    // 4th start attempt hits per-IP limiter (3)
    const s4 = await fetch(`${url}/api/demo/start`, { method: "POST" });
    expect(s4.status).toBe(429);
    expect((await s4.json()).code).toBe("RATE_LIMIT_EXCEEDED");

    // Max amount enforced on both payments & checkout
    expect((await fetch(`${url}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie1 },
      body: JSON.stringify({ amountRupees: 501, scenario: "success" })
    })).status).toBe(400);
    expect((await fetch(`${url}/api/checkout/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie1 },
      body: JSON.stringify({ amountRupees: 501 })
    })).status).toBe(400);

    // 2 payments allowed across /api/payments + /api/checkout/sessions; 3rd rejected
    expect((await fetch(`${url}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie1 },
      body: JSON.stringify({ amountRupees: 100, scenario: "success" })
    })).status).toBe(201);
    expect((await fetch(`${url}/api/checkout/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie1 },
      body: JSON.stringify({ amountRupees: 100 })
    })).status).toBe(201);
    const over = await fetch(`${url}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie1 },
      body: JSON.stringify({ amountRupees: 100, scenario: "success" })
    });
    expect(over.status).toBe(429);
    expect((await over.json()).code).toBe("DEMO_PAYMENT_LIMIT_REACHED");
  });

  it("cleans up on expiry, closes SSE streams, clears on end, and sweeps leftover merchants on restart", async () => {
    let fakeNow = 1_700_000_000_000;
    const { url, up, demoManager } = await boot({ DEMO_SESSION_TTL_MS: "10000" }, () => fakeNow);

    const s1 = await fetch(`${url}/api/demo/start`, { method: "POST" });
    const cookie1 = extractCookiePair(s1.headers.get("set-cookie"));
    const body1 = await s1.json();

    const sse1 = await openSseWithCookie(`${url}/api/stream`, cookie1);
    sseHandles.push(sse1);
    await new Promise((r) => setTimeout(r, 80));
    expect(sse1.isEnded()).toBe(false);

    // Advance past TTL and sweep -> closes stream + cleans up webhook, merchant, receiver secret
    fakeNow += 11_000;
    await demoManager.sweepExpired();
    await new Promise((r) => setTimeout(r, 50));
    expect(sse1.isEnded()).toBe(true);
    expect(up.cleanupEvents.some((e) => e.merchantId === body1.merchantId)).toBe(true);
    expect(up.merchants.get(body1.merchantId).status).toBe("disabled");
    expect((await fetch(`${url}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie1 },
      body: JSON.stringify({ amountRupees: 50, scenario: "success" })
    })).status).toBe(401);

    // Explicit end cleans up immediately and clears cookie
    const s2 = await fetch(`${url}/api/demo/start`, { method: "POST" });
    const cookie2 = extractCookiePair(s2.headers.get("set-cookie"));
    const body2 = await s2.json();
    const endRes = await fetch(`${url}/api/demo/end`, { method: "POST", headers: { Cookie: cookie2 } });
    expect(endRes.status).toBe(200);
    expect(endRes.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(endRes.headers.get("set-cookie")).not.toContain("; Secure");
    expect(up.merchants.get(body2.merchantId).status).toBe("disabled");

    // Restart sweep disables only active "Rayspay Demo Session " merchants
    const leftover = await up.bootstrapFn({ name: `${DEMO_MERCHANT_NAME_PREFIX}leftover1` });
    const normal = await up.bootstrapFn({ name: "Rayspay Live Dashboard Demo" });
    const sweep = await disableLeftoverDemoMerchants({ config: makeDemoConfig(), fetchFn: up.fetchFn });
    expect(sweep.disabledCount).toBe(1);
    expect(up.merchants.get(leftover.merchantId).status).toBe("disabled");
    expect(up.merchants.get(normal.merchantId).status).toBe("active");
  });

  it("sets and clears demo session cookie with Secure when DASHBOARD_COOKIE_SECURE=true", async () => {
    const { url } = await boot({ DASHBOARD_COOKIE_SECURE: "true" });
    const startRes = await fetch(`${url}/api/demo/start`, { method: "POST" });
    expect(startRes.status).toBe(201);
    const startCookie = startRes.headers.get("set-cookie") ?? "";
    expect(startCookie).toContain("HttpOnly");
    expect(startCookie).toContain("SameSite=Lax");
    expect(startCookie).toContain("; Secure");

    const endRes = await fetch(`${url}/api/demo/end`, {
      method: "POST",
      headers: { Cookie: extractCookiePair(startCookie) }
    });
    expect(endRes.status).toBe(200);
    const endCookie = endRes.headers.get("set-cookie") ?? "";
    expect(endCookie).toContain("Max-Age=0");
    expect(endCookie).toContain("; Secure");
  });
});
