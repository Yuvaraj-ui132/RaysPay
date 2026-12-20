// @vitest-environment node
import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createDashboardApp, isValidUuid, validateCreatePaymentBody } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import { createDiffTracker } from "../server/diff.js";
import { makeDemoMerchantReference } from "../../../scripts/demo.mjs";

const SECRET_KEY = "rk_test_super_secret_merchant_api_key_value_do_not_leak";
const ADMIN_TOKEN = "dash-test-admin-token-at-least-24-chars";
const JWT_SECRET = "dash-test-ledger-jwt-secret-at-least-32-bytes";
const MERCHANT_ID = "11111111-1111-4111-8111-111111111111";

function makeConfig(overrides = {}) {
  return {
    port: 0,
    paymentsBaseUrl: "http://payments.test:8080",
    ledgerBaseUrl: "http://ledger.test:8080",
    receiverBaseUrl: "http://receiver.test:4001",
    webhookTargetUrl: "http://receiver.test:4001/webhooks",
    paymentsAdminToken: ADMIN_TOKEN,
    ledgerJwtSecret: JWT_SECRET,
    ledgerJwtIssuer: "ledgerguard",
    pollIntervalMs: 60_000,
    keepAliveMs: 60_000,
    maxSseClients: 2,
    rateLimitPerMinute: 100,
    upstreamTimeoutMs: 5000,
    ...overrides
  };
}

function makeFakeUpstream() {
  const payments = [];
  let balances = { clearingPaise: 0, merchantPaise: 0, feesPaise: 0 };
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
        LEDGER_BASE_URL: "http://ledger:8080",
        RECEIVER_BASE_URL: "http://receiver:4001",
        DASHBOARD_WEBHOOK_URL: "http://receiver:4001/webhooks",
        PAYMENTS_ADMIN_TOKEN: "change-me",
        LEDGER_JWT_SECRET: JWT_SECRET
      })
    ).toThrow(/change-me/);
  });
});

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
    const b1 = { clearingPaise: 0, merchantPaise: 0, feesPaise: 0 };
    const w1 = { eventId: "w-1", eventType: "payment.created", signatureVerified: true, receivedAt: "t1", payload: { paymentId: "p-1" } };

    const first = tracker.diffSnapshot({ payments: [p1], balances: b1, webhooks: [w1] });
    expect(first.map((e) => e.event)).toEqual(["payment_status", "balances", "webhook_received"]);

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
      balances: { clearingPaise: 1000, merchantPaise: 980, feesPaise: 20 },
      webhooks: [w1]
    });
    expect(fourth).toHaveLength(1);
    expect(fourth[0].event).toBe("balances");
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
    expect(createText).not.toContain(JWT_SECRET);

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
    expect(buf).not.toContain(JWT_SECRET);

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
      readBalancesFn: async () => ({ clearingPaise: 0, merchantPaise: 0, feesPaise: 0 })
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
});
