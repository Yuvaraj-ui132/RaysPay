// @vitest-environment node
import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createDashboardApp, isAllowedHost, isValidUuid, validateCreatePaymentBody } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import { createDiffTracker } from "../server/diff.js";
import { makeDemoMerchantReference } from "../../../scripts/demo.mjs";

const SECRET_KEY = "rk_test_super_secret_merchant_api_key_value_do_not_leak";
const ADMIN_TOKEN = "dash-test-admin-token-at-least-24-chars";
const MERCHANT_ID = "11111111-1111-4111-8111-111111111111";

function makeConfig(overrides = {}) {
  return {
    port: 0,
    paymentsBaseUrl: "http://payments.test:8080",
    receiverBaseUrl: "http://receiver.test:4001",
    webhookTargetUrl: "http://receiver.test:4001/webhooks",
    paymentsAdminToken: ADMIN_TOKEN,
    pollIntervalMs: 60_000,
    balanceRetryCooldownMs: 15_000,
    keepAliveMs: 60_000,
    maxSseClients: 2,
    rateLimitPerMinute: 100,
    upstreamTimeoutMs: 5000,
    ...overrides
  };
}

function makeFakeUpstream() {
  const payments = [];
  let balances = { merchantPaise: 0, currency: "INR", asOf: "2026-12-27T06:00:00Z", unavailable: false };
  const webhooks = [];

  const fetchFn = async (url, opts = {}) => {
    if (url.endsWith("/v1/payments") && opts.method === "POST") {
      const body = JSON.parse(opts.body);
      const p = {
        id: "22222222-2222-4222-8222-222222222222",
        status: "created",
        amountPaise: body.amountPaise,
        currency: "INR",
        merchantReference: null,
        createdAt: "2026-12-20T10:00:00.000Z",
        leakedKey: SECRET_KEY
      };
      payments.push(p);
      return { ok: true, status: 201, json: async () => p };
    }
    if (url.includes("/confirm") && opts.method === "POST") {
      return { ok: true, status: 202, json: async () => ({ status: "created", message: "authorization requested" }) };
    }
    if (url.includes("/capture") && opts.method === "POST") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "22222222-2222-4222-8222-222222222222",
          status: "captured",
          amountPaise: 10_000,
          feePaise: 200,
          netPaise: 9_800,
          currency: "INR",
          updatedAt: "2026-12-20T10:00:02.000Z",
          apiKey: SECRET_KEY
        })
      };
    }
    if (url.includes("/refunds") && opts.method === "POST") {
      return {
        ok: true,
        status: 201,
        json: async () => ({
          id: "22222222-2222-4222-8222-222222222222",
          status: "refunded",
          amountPaise: 10_000,
          currency: "INR",
          updatedAt: "2026-12-20T10:00:03.000Z",
          apiKey: SECRET_KEY
        })
      };
    }
    if (url.includes("/v1/payments?limit=")) {
      return { ok: true, status: 200, json: async () => ({ data: payments }) };
    }
    if (url.endsWith("/events")) {
      return { ok: true, status: 200, json: async () => ({ events: webhooks }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  return {
    fetchFn,
    readBalancesFn: async () => balances,
    setBalances: (b) => { balances = b; },
    payments,
    webhooks
  };
}

function openSse(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let buffer = "";
      res.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
      });
      resolve({
        status: res.statusCode,
        headers: res.headers,
        getBuffer: () => buffer,
        close: () => {
          req.destroy();
          res.destroy();
        }
      });
    });
    req.on("error", reject);
  });
}

describe("dashboard config fail-closed rules", () => {
  it("fails when required env vars are missing or weak", () => {
    expect(() => loadConfig({})).toThrow(/PAYMENTS_BASE_URL/);
    expect(() =>
      loadConfig({
        PAYMENTS_BASE_URL: "http://payments:8080",
        RECEIVER_BASE_URL: "http://receiver:4001",
        DASHBOARD_WEBHOOK_URL: "http://receiver:4001/webhooks",
        DEMO_MODE: "true",
        PAYMENTS_ADMIN_TOKEN: "change-me",
        RECEIVER_ADMIN_TOKEN: "receiver-admin-token-at-least-24-chars"
      })
    ).toThrow(/change-me/);
    expect(() =>
      loadConfig({
        PAYMENTS_BASE_URL: "http://payments:8080",
        RECEIVER_BASE_URL: "http://receiver:4001",
        DASHBOARD_WEBHOOK_URL: "http://receiver:4001/webhooks",
        DEMO_MODE: "true"
      })
    ).toThrow(/PAYMENTS_ADMIN_TOKEN/);
    expect(() =>
      loadConfig({
        PAYMENTS_BASE_URL: "http://payments:8080",
        RECEIVER_BASE_URL: "http://receiver:4001",
        DASHBOARD_WEBHOOK_URL: "http://receiver:4001/webhooks"
      })
    ).toThrow(/RECEIVER_ADMIN_TOKEN/);
  });

  it("loads without PAYMENTS_ADMIN_TOKEN when DEMO_MODE=false and defaults signupEnabled to false", () => {
    const cfg = loadConfig({
      PAYMENTS_BASE_URL: "http://payments:8080",
      RECEIVER_BASE_URL: "http://receiver:4001",
      DASHBOARD_WEBHOOK_URL: "http://receiver:4001/webhooks",
      RECEIVER_ADMIN_TOKEN: "receiver-admin-token-at-least-24-chars"
    });
    expect(cfg.demoMode).toBe(false);
    expect(cfg.signupEnabled).toBe(false);
    expect(cfg.cookieSecure).toBe(false);
    expect(cfg.paymentsAdminToken).toBeNull();
    expect(cfg.pollIntervalMs).toBe(3000);
    expect(cfg.balanceRetryCooldownMs).toBe(15000);
    expect(cfg.allowedHosts).toEqual(["localhost", "127.0.0.1", "::1", "dashboard"]);
    expect("ledgerJwtSecret" in cfg).toBe(false);
    expect("ledgerBaseUrl" in cfg).toBe(false);

    const custom = loadConfig({
      PAYMENTS_BASE_URL: "http://payments:8080",
      RECEIVER_BASE_URL: "http://receiver:4001",
      DASHBOARD_WEBHOOK_URL: "http://receiver:4001/webhooks",
      RECEIVER_ADMIN_TOKEN: "receiver-admin-token-at-least-24-chars",
      PAYMENTS_AUTH_SIGNUP_ENABLED: "true",
      DASHBOARD_COOKIE_SECURE: "true",
      DASHBOARD_ALLOWED_HOSTS: "localhost, 127.0.0.1, Dashboard.Internal"
    });
    expect(custom.signupEnabled).toBe(true);
    expect(custom.cookieSecure).toBe(true);
    expect(custom.allowedHosts).toEqual(["localhost", "127.0.0.1", "dashboard.internal"]);

    expect(() =>
      loadConfig({
        PAYMENTS_BASE_URL: "http://payments:8080",
        RECEIVER_BASE_URL: "http://receiver:4001",
        DASHBOARD_WEBHOOK_URL: "http://receiver:4001/webhooks",
        RECEIVER_ADMIN_TOKEN: "receiver-admin-token-at-least-24-chars",
        DASHBOARD_COOKIE_SECURE: "yes"
      })
    ).toThrow(/DASHBOARD_COOKIE_SECURE/);
  });
});

function rawSocketGet(port, reqPath, rawHostLine) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port }, () => {
      const hostPart = rawHostLine === null ? "" : `${rawHostLine}\r\n`;
      socket.write(`GET ${reqPath} HTTP/1.1\r\n${hostPart}Connection: close\r\n\r\n`);
    });
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
    });
    socket.on("end", () => {
      const statusLine = data.split("\r\n")[0] ?? "";
      const match = /HTTP\/1\.[01]\s+(\d{3})/.exec(statusLine);
      resolve({ status: match ? Number(match[1]) : 0, body: data });
    });
    socket.on("error", reject);
  });
}

function rawGetWithHost(port, reqPath, hostHeader) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (hostHeader !== undefined) {
      headers.Host = hostHeader;
    }
    const req = http.request(
      { hostname: "127.0.0.1", port, path: reqPath, method: "GET", headers },
      (res) => {
        let body = "";
        res.on("data", (chunk) => {
          body += chunk.toString("utf8");
        });
        res.on("end", () => resolve({ status: res.statusCode, body }));
      }
    );
    req.on("error", reject);
    req.end();
  });
}

describe("input validation", () => {
  it("validates amountRupees (1..100000 integer), scenario, and unknown fields", () => {
    expect(validateCreatePaymentBody({ amountRupees: 1, scenario: "success" })).toEqual({
      ok: true,
      amountPaise: 100,
      scenario: "success"
    });
    expect(validateCreatePaymentBody({ amountRupees: 100_000, scenario: "random" })).toEqual({
      ok: true,
      amountPaise: 10_000_000,
      scenario: "random"
    });
    expect(validateCreatePaymentBody({ amountRupees: 0, scenario: "success" }).ok).toBe(false);
    expect(validateCreatePaymentBody({ amountRupees: 100_001, scenario: "success" }).ok).toBe(false);
    expect(validateCreatePaymentBody({ amountRupees: 10.5, scenario: "success" }).ok).toBe(false);
    expect(validateCreatePaymentBody({ amountRupees: "100", scenario: "success" }).ok).toBe(false);
    expect(validateCreatePaymentBody({ amountRupees: 100, scenario: "invalid" }).ok).toBe(false);
    expect(validateCreatePaymentBody({ amountRupees: 100, scenario: "success", extra: 1 }).ok).toBe(false);
    expect(isValidUuid("22222222-2222-4222-8222-222222222222")).toBe(true);
    expect(isValidUuid("not-a-uuid")).toBe(false);
  });
});

describe("SSE change diffing", () => {
  it("pushes only changed payment statuses, balances, and new webhooks", () => {
    const tracker = createDiffTracker();
    const p1 = { id: "p-1", status: "created", amountPaise: 1000, currency: "INR", createdAt: "t1" };
    const b1 = { merchantPaise: 0, currency: "INR", asOf: "t1", unavailable: false };
    const w1 = { eventId: "w-1", eventType: "payment.created", signatureVerified: true, receivedAt: "t1", payload: { paymentId: "p-1" } };

    const first = tracker.diffSnapshot({ payments: [p1], balances: b1, webhooks: [w1] });
    expect(first.map((e) => e.event)).toEqual(["payment_status", "balances", "webhook_received"]);
    expect(first[1].data).toEqual({ merchantPaise: 0, currency: "INR", asOf: "t1", unavailable: false });

    // Identical snapshot produces zero events
    const second = tracker.diffSnapshot({ payments: [p1], balances: b1, webhooks: [w1] });
    expect(second).toHaveLength(0);

    // Only changed payment status is emitted
    const third = tracker.diffSnapshot({
      payments: [{ ...p1, status: "authorized" }],
      balances: b1,
      webhooks: [w1]
    });
    expect(third).toHaveLength(1);
    expect(third[0].event).toBe("payment_status");
    expect(third[0].data.status).toBe("authorized");

    // Only changed balances emitted
    const fourth = tracker.diffSnapshot({
      payments: [{ ...p1, status: "authorized" }],
      balances: { merchantPaise: 980, currency: "INR", asOf: "t2", unavailable: false },
      webhooks: [w1]
    });
    expect(fourth).toHaveLength(1);
    expect(fourth[0].event).toBe("balances");
    expect(fourth[0].data.merchantPaise).toBe(980);

    // Transitioning to unavailable emits null + unavailable: true (never 0 or stale)
    const fifth = tracker.diffSnapshot({
      payments: [{ ...p1, status: "authorized" }],
      balances: { merchantPaise: null, currency: "INR", asOf: null, unavailable: true },
      webhooks: [w1]
    });
    expect(fifth).toHaveLength(1);
    expect(fifth[0].data).toEqual({ merchantPaise: null, currency: "INR", asOf: null, unavailable: true });
  });
});

describe("dashboard HTTP API, SSE client cap, and secret isolation", () => {
  let ctx;
  let server;
  let url;
  let fake;

  afterEach(async () => {
    if (ctx) {
      ctx.close();
      ctx = undefined;
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      server = undefined;
    }
  });

  async function boot(overrides = {}) {
    fake = makeFakeUpstream();
    ctx = createDashboardApp({
      config: makeConfig(overrides),
      merchantState: { merchantId: MERCHANT_ID, apiKey: SECRET_KEY },
      fetchFn: fake.fetchFn,
      readBalancesFn: fake.readBalancesFn
    });
    server = await new Promise((resolve) => {
      const s = ctx.app.listen(0, "127.0.0.1", () => resolve(s));
    });
    url = `http://127.0.0.1:${server.address().port}`;
  }

  it("enforces security headers, UUID checks, and never leaks the merchant key in API responses", async () => {
    await boot();
    const healthRes = await fetch(`${url}/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("content-security-policy")).toContain("default-src 'self'");

    const badCreate = await fetch(`${url}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amountRupees: 0, scenario: "success" })
    });
    expect(badCreate.status).toBe(400);

    const createRes = await fetch(`${url}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amountRupees: 100, scenario: "success" })
    });
    expect(createRes.status).toBe(201);
    const createText = await createRes.text();
    expect(createText).not.toContain(SECRET_KEY);
    expect(createText).not.toContain(ADMIN_TOKEN);

    expect((await fetch(`${url}/api/payments/not-uuid/capture`, { method: "POST" })).status).toBe(400);
    expect((await fetch(`${url}/api/payments/not-uuid/refund`, { method: "POST" })).status).toBe(400);

    const capRes = await fetch(`${url}/api/payments/22222222-2222-4222-8222-222222222222/capture`, { method: "POST" });
    expect(capRes.status).toBe(200);
    expect(await capRes.text()).not.toContain(SECRET_KEY);

    const refRes = await fetch(`${url}/api/payments/22222222-2222-4222-8222-222222222222/refund`, { method: "POST" });
    expect(refRes.status).toBe(200);
    expect(await refRes.text()).not.toContain(SECRET_KEY);
  });

  it("caps SSE clients at maxSseClients and never leaks secrets in SSE events", async () => {
    await boot({ maxSseClients: 2 });
    fake.payments.push({
      id: "22222222-2222-4222-8222-222222222222",
      status: "created",
      amountPaise: 10_000,
      currency: "INR",
      merchantReference: null,
      createdAt: "2026-12-20T10:00:00.000Z"
    });
    fake.webhooks.push({
      eventId: "w-1",
      eventType: "payment.created",
      signatureVerified: true,
      receivedAt: "2026-12-20T10:00:00.000Z",
      payload: { paymentId: "22222222-2222-4222-8222-222222222222", merchantId: MERCHANT_ID, apiKey: SECRET_KEY }
    });

    const c1 = await openSse(`${url}/api/stream`);
    const c2 = await openSse(`${url}/api/stream`);
    expect(c1.status).toBe(200);
    expect(c2.status).toBe(200);

    const c3 = await fetch(`${url}/api/stream`);
    expect(c3.status).toBe(429);

    await new Promise((r) => setTimeout(r, 100));
    const buf = c1.getBuffer();
    expect(buf).toContain("event: payment_status");
    expect(buf).toContain("event: balances");
    expect(buf).toContain("event: webhook_received");
    expect(buf).not.toContain(SECRET_KEY);
    expect(buf).not.toContain(ADMIN_TOKEN);

    c1.close();
    c2.close();
  });

  it("removes client and stops timers if disconnected during initial snapshot fetch", async () => {
    let resolveDeferred;
    const deferred = new Promise((resolve) => {
      resolveDeferred = resolve;
    });

    const slowFetch = async (targetUrl) => {
      if (targetUrl.includes("/v1/payments?limit=")) {
        await deferred;
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
      }
      if (targetUrl.endsWith("/events")) {
        return { ok: true, status: 200, json: async () => ({ events: [] }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    ctx = createDashboardApp({
      config: makeConfig({ maxSseClients: 5 }),
      merchantState: { merchantId: MERCHANT_ID, apiKey: SECRET_KEY },
      fetchFn: slowFetch,
      readBalancesFn: async () => ({ merchantPaise: 0, currency: "INR", asOf: "t0", unavailable: false })
    });
    server = await new Promise((resolve) => {
      const s = ctx.app.listen(0, "127.0.0.1", () => resolve(s));
    });
    url = `http://127.0.0.1:${server.address().port}`;

    const client = await openSse(`${url}/api/stream`);
    expect(client.status).toBe(200);
    expect(ctx.getClientCount()).toBe(1);
    expect(ctx.hasActiveTimers()).toBe(true);

    // Disconnect while fetchSnapshot is still waiting on deferred
    client.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(ctx.getClientCount()).toBe(0);
    expect(ctx.hasActiveTimers()).toBe(false);

    // Resolve deferred fetch; server must not write or leak client/timers
    resolveDeferred();
    await new Promise((r) => setTimeout(r, 50));
    expect(ctx.getClientCount()).toBe(0);
    expect(ctx.hasActiveTimers()).toBe(false);
  });

  it("does not consume shared diff state when client B connects so client A still gets changes", async () => {
    await boot({ maxSseClients: 5 });
    const pid = "33333333-3333-4333-8333-333333333333";
    fake.payments.push({
      id: pid,
      status: "created",
      amountPaise: 10_000,
      currency: "INR",
      merchantReference: null,
      createdAt: "2026-12-20T10:00:00.000Z"
    });

    const clientA = await openSse(`${url}/api/stream`);
    await ctx.pollOnce(); // primes shared diffTracker with "created"
    expect(clientA.getBuffer()).toContain('"status":"created"');

    // Status changes between polls
    fake.payments[0] = { ...fake.payments[0], status: "authorized" };

    // Client B connects BEFORE next poll runs
    const clientB = await openSse(`${url}/api/stream`);
    await new Promise((r) => setTimeout(r, 50));
    expect(clientB.getBuffer()).toContain('"status":"authorized"');

    // Next normal poll must STILL deliver "authorized" to client A
    await ctx.pollOnce();
    await new Promise((r) => setTimeout(r, 50));
    expect(clientA.getBuffer()).toContain('"status":"authorized"');

    clientA.close();
    clientB.close();
  });

  it("generates 1,000 demo merchantReference values without any 13+ digit run", () => {
    const digits13Plus = /\d{13,}/;
    for (let i = 0; i < 1000; i++) {
      const ref = makeDemoMerchantReference();
      expect(ref).toMatch(/^[A-Za-z0-9_.:-]{1,128}$/);
      expect(digits13Plus.test(ref)).toBe(false);
      expect(digits13Plus.test(ref.replace(/[ -]/g, ""))).toBe(false);
    }
  });

  it("allows loopback and Docker service Host headers and rejects unknown/malformed Host headers (DNS rebinding)", async () => {
    expect(isAllowedHost("localhost:3001")).toBe(true);
    expect(isAllowedHost("LOCALHOST")).toBe(true);
    expect(isAllowedHost("127.0.0.1:3001")).toBe(true);
    expect(isAllowedHost("[::1]:3001")).toBe(true);
    expect(isAllowedHost("dashboard:3001")).toBe(true);
    expect(isAllowedHost("dashboard")).toBe(true);
    expect(isAllowedHost("evil.example:3001")).toBe(false);
    expect(isAllowedHost("127.0.0.1.nip.io:3001")).toBe(false);
    expect(isAllowedHost("localhost@evil.example")).toBe(false);
    expect(isAllowedHost("localhost:99999")).toBe(false);
    expect(isAllowedHost("localhost.")).toBe(false);
    expect(isAllowedHost("localhost, evil.example")).toBe(false);
    expect(isAllowedHost("")).toBe(false);
    expect(isAllowedHost(undefined)).toBe(false);

    await boot();
    const port = server.address().port;

    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, `dashboard:${port}`]) {
      const res = await rawGetWithHost(port, "/health", host);
      expect(res.status).toBe(200);
    }
    for (const badHost of ["evil.example", `evil.example:${port}`, "127.0.0.1.nip.io", "localhost@evil.example"]) {
      const res = await rawGetWithHost(port, "/health", badHost);
      expect(res.status, `badHost=${badHost}`).toBe(403);
      expect(res.body).toContain("INVALID_HOST");
      const sseRes = await rawGetWithHost(port, "/api/stream", badHost);
      expect(sseRes.status, `sse badHost=${badHost}`).toBe(403);
    }
    // Verify truly empty Host header over raw TCP (node:http fills in hostname:port if empty)
    const emptyHostRes = await rawSocketGet(port, "/health", "Host: ");
    expect([400, 403]).toContain(emptyHostRes.status);
    const missingHostRes = await rawSocketGet(port, "/health", null);
    expect([400, 403]).toContain(missingHostRes.status);
  });

  it("polls upstream at pollIntervalMs (~3000 ms default), not every 1000 ms", async () => {
    let paymentListCalls = 0;
    const countingFetch = async (targetUrl) => {
      if (targetUrl.includes("/v1/payments?limit=")) {
        paymentListCalls++;
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
      }
      if (targetUrl.endsWith("/events")) {
        return { ok: true, status: 200, json: async () => ({ events: [] }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    ctx = createDashboardApp({
      config: makeConfig({ pollIntervalMs: undefined }),
      merchantState: { merchantId: MERCHANT_ID, apiKey: SECRET_KEY },
      fetchFn: countingFetch,
      readBalancesFn: async () => ({ merchantPaise: 0, currency: "INR", asOf: "t0", unavailable: false })
    });
    server = await new Promise((resolve) => {
      const s = ctx.app.listen(0, "127.0.0.1", () => resolve(s));
    });
    url = `http://127.0.0.1:${server.address().port}`;

    const client = await openSse(`${url}/api/stream`);
    await new Promise((r) => setTimeout(r, 150));
    expect(paymentListCalls).toBe(1); // initial snapshot

    // After 2.2 s, a 1 s poller would have fired 2+ extra polls; a 3 s poller must have fired 0
    await new Promise((r) => setTimeout(r, 2200));
    expect(paymentListCalls).toBe(1);

    // After ~3.5 s total, the 3 s poller should have fired exactly 1 scheduled poll
    await new Promise((r) => setTimeout(r, 1300));
    expect(paymentListCalls).toBe(2);

    client.close();
  });

  it("fetches /v1/balances only on first load, payment change, or retry cooldown; emits unavailable on failure", async () => {
    let nowMs = 1_000_000;
    let balanceCalls = 0;
    let failBalances = false;
    let balanceAmount = 9_800;
    const payments = [
      {
        id: "44444444-4444-4444-8444-444444444444",
        status: "captured",
        amountPaise: 10_000,
        currency: "INR",
        createdAt: "2026-12-27T06:00:00Z"
      }
    ];

    const customFetch = async (targetUrl) => {
      if (targetUrl.includes("/v1/payments?limit=")) {
        return { ok: true, status: 200, json: async () => ({ data: payments }) };
      }
      if (targetUrl.endsWith("/events")) {
        return { ok: true, status: 200, json: async () => ({ events: [] }) };
      }
      if (targetUrl.endsWith("/v1/balances")) {
        balanceCalls++;
        if (failBalances) {
          return { ok: false, status: 503, json: async () => ({ code: "PAYMENT_LEDGER_UNAVAILABLE" }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ merchantPaise: balanceAmount, currency: "INR", asOf: "2026-12-27T06:00:00Z" })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    ctx = createDashboardApp({
      config: makeConfig({ balanceRetryCooldownMs: 15_000 }),
      merchantState: { merchantId: MERCHANT_ID, apiKey: SECRET_KEY },
      fetchFn: customFetch,
      nowFn: () => nowMs
    });
    server = await new Promise((resolve) => {
      const s = ctx.app.listen(0, "127.0.0.1", () => resolve(s));
    });
    url = `http://127.0.0.1:${server.address().port}`;

    // 1. First load fetches /v1/balances once
    const client = await openSse(`${url}/api/stream`);
    await new Promise((r) => setTimeout(r, 100));
    expect(balanceCalls).toBe(1);
    expect(client.getBuffer()).toContain('"merchantPaise":9800');
    expect(client.getBuffer()).not.toContain("clearingPaise");
    expect(client.getBuffer()).not.toContain("feesPaise");

    // 2. Unchanged polls and non-balance-affecting changes (created/authorized) do NOT call /v1/balances
    await ctx.pollOnce();
    payments.push({
      id: "55555555-5555-4555-8555-555555555555",
      status: "created",
      amountPaise: 5_000,
      currency: "INR",
      createdAt: "2026-12-27T06:00:01Z"
    });
    await ctx.pollOnce();
    payments[1] = { ...payments[1], status: "authorized" };
    await ctx.pollOnce();
    expect(balanceCalls).toBe(1);

    // 3. Payment changes while /v1/balances returns 503 -> emits unavailable:true (never 0 or stale 9800)
    failBalances = true;
    payments[0] = { ...payments[0], status: "refunded" };
    await ctx.pollOnce();
    await new Promise((r) => setTimeout(r, 50));
    expect(balanceCalls).toBe(2);
    expect(client.getBuffer()).toContain('"merchantPaise":null');
    expect(client.getBuffer()).toContain('"unavailable":true');

    // 4. Subsequent poll BEFORE retry cooldown does NOT retry /v1/balances
    nowMs += 3_000;
    await ctx.pollOnce();
    expect(balanceCalls).toBe(2);

    // 5. Poll AFTER cooldown retries and recovers cleanly to new balance
    failBalances = false;
    balanceAmount = 0;
    nowMs += 13_000;
    await ctx.pollOnce();
    await new Promise((r) => setTimeout(r, 50));
    expect(balanceCalls).toBe(3);
    expect(client.getBuffer()).toContain('"merchantPaise":0,"currency":"INR"');

    client.close();
  });

  it("returns 429 (not 502) and forwards numeric Retry-After when payments rate-limits requests", async () => {
    let force429 = "";
    const rlFetch = async (targetUrl, opts = {}) => {
      if (force429 === "create" && targetUrl.endsWith("/v1/payments") && opts.method === "POST") {
        return { ok: false, status: 429, headers: new Headers({ "Retry-After": "12" }), json: async () => ({}) };
      }
      if (force429 === "confirm" && targetUrl.includes("/confirm")) {
        return { ok: false, status: 429, headers: new Headers({ "Retry-After": "bad" }), json: async () => ({}) };
      }
      if (force429 === "capture" && targetUrl.includes("/capture")) {
        return { ok: false, status: 429, headers: new Headers({ "Retry-After": "5" }), json: async () => ({}) };
      }
      if (force429 === "refund" && targetUrl.includes("/refunds")) {
        return { ok: false, status: 429, headers: new Headers(), json: async () => ({}) };
      }
      if (targetUrl.endsWith("/v1/payments") && opts.method === "POST") {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            id: "22222222-2222-4222-8222-222222222222",
            status: "created",
            amountPaise: 10_000,
            currency: "INR",
            createdAt: "2026-12-20T10:00:00.000Z"
          })
        };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    };

    ctx = createDashboardApp({
      config: makeConfig(),
      merchantState: { merchantId: MERCHANT_ID, apiKey: SECRET_KEY },
      fetchFn: rlFetch,
      readBalancesFn: async () => ({ merchantPaise: 0, currency: "INR", asOf: "t0", unavailable: false })
    });
    server = await new Promise((resolve) => {
      const s = ctx.app.listen(0, "127.0.0.1", () => resolve(s));
    });
    url = `http://127.0.0.1:${server.address().port}`;

    force429 = "create";
    const r1 = await fetch(`${url}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amountRupees: 100, scenario: "success" })
    });
    expect(r1.status).toBe(429);
    expect(r1.headers.get("retry-after")).toBe("12");
    expect((await r1.json()).code).toBe("RATE_LIMIT_EXCEEDED");

    force429 = "confirm";
    const r2 = await fetch(`${url}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amountRupees: 100, scenario: "success" })
    });
    expect(r2.status).toBe(429);
    expect(r2.headers.get("retry-after")).toBeNull();

    force429 = "capture";
    const r3 = await fetch(`${url}/api/payments/22222222-2222-4222-8222-222222222222/capture`, { method: "POST" });
    expect(r3.status).toBe(429);
    expect(r3.headers.get("retry-after")).toBe("5");

    force429 = "refund";
    const r4 = await fetch(`${url}/api/payments/22222222-2222-4222-8222-222222222222/refund`, { method: "POST" });
    expect(r4.status).toBe(429);
  });
});
