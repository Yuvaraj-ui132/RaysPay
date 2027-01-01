import { describe, expect, it } from "vitest";
import { createDashboardApp } from "../server/app.js";

const BASE_CONFIG = {
  paymentsBaseUrl: "http://payments.local:8080",
  receiverBaseUrl: "http://receiver.local:4001",
  webhookTargetUrl: "http://receiver.local:4001/webhooks",
  paymentsAdminToken: null,
  receiverAdminToken: "receiver-admin-token-at-least-24-chars",
  signupEnabled: true,
  sessionCookieMaxAgeSeconds: 3600,
  pollIntervalMs: 60_000,
  keepAliveMs: 60_000,
  maxSseClients: 20,
  rateLimitPerMinute: 500,
  upstreamTimeoutMs: 2000,
  allowedHosts: ["localhost", "127.0.0.1"],
  demoMode: false
};

function startServer(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function makeUpstreamFake() {
  const merchants = new Map(); // merchantId -> { name, email, password, disabled }
  const emailToId = new Map();
  const sessions = new Map(); // token -> { merchantId, expired, revoked }
  const payments = new Map(); // paymentId -> { id, merchantId, status, amountPaise, currency, createdAt }
  const webhooks = []; // { eventId, eventType, signatureVerified, receivedAt, payload }
  const receiverSecrets = new Map(); // merchantId -> secret
  const webhookEndpoints = new Map(); // merchantId -> { id, url }
  const seenXff = [];
  let endpointCreateCount = 0;

  function jsonResp(status, body) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(),
      json: async () => body
    };
  }

  function authToken(headers) {
    const h = headers?.Authorization ?? headers?.authorization ?? "";
    return h.startsWith("Bearer ") ? h.slice(7).trim() : null;
  }

  function resolveSession(headers) {
    const tok = authToken(headers);
    if (!tok) return null;
    const s = sessions.get(tok);
    if (!s || s.expired || s.revoked) return null;
    const m = merchants.get(s.merchantId);
    if (!m || m.disabled) return null;
    return { token: tok, merchantId: s.merchantId, merchant: m };
  }

  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    const method = (init.method ?? "GET").toUpperCase();
    const headers = init.headers ?? {};
    const body = init.body ? JSON.parse(init.body) : null;

    if (u.origin === "http://payments.local:8080") {
      seenXff.push({ path: u.pathname, xff: headers["X-Forwarded-For"] ?? headers["x-forwarded-for"] ?? null });

      if (method === "POST" && u.pathname === "/v1/auth/signup") {
        const emailNorm = String(body.email).trim().toLowerCase();
        if (emailToId.has(emailNorm)) {
          return jsonResp(409, { code: "EMAIL_ALREADY_EXISTS", message: "Duplicate email" });
        }
        const merchantId = `m-${merchants.size + 1}`;
        const token = `rs_test_token_${merchantId}_${"x".repeat(30)}`;
        merchants.set(merchantId, {
          merchantId,
          name: body.businessName,
          email: body.email,
          password: body.password,
          disabled: false
        });
        emailToId.set(emailNorm, merchantId);
        sessions.set(token, { merchantId, expired: false, revoked: false });
        return jsonResp(201, {
          merchantId,
          businessName: body.businessName,
          email: body.email,
          sessionToken: token,
          expiresAt: new Date(Date.now() + 3600_000).toISOString()
        });
      }

      if (method === "POST" && u.pathname === "/v1/auth/login") {
        const merchantId = emailToId.get(String(body.email).trim().toLowerCase());
        const m = merchantId ? merchants.get(merchantId) : null;
        if (!m || m.password !== body.password || m.disabled) {
          return jsonResp(401, { code: "INVALID_CREDENTIALS", message: "Invalid email or password" });
        }
        const token = `rs_test_login_${merchantId}_${Math.random().toString(36).slice(2, 10)}`;
        sessions.set(token, { merchantId, expired: false, revoked: false });
        return jsonResp(200, {
          merchantId,
          businessName: m.name,
          email: m.email,
          sessionToken: token,
          expiresAt: new Date(Date.now() + 3600_000).toISOString()
        });
      }

      if (method === "POST" && u.pathname === "/v1/auth/logout") {
        const tok = authToken(headers);
        if (tok && sessions.has(tok)) sessions.get(tok).revoked = true;
        return jsonResp(200, { revoked: true });
      }

      if (method === "GET" && u.pathname === "/v1/auth/me") {
        const s = resolveSession(headers);
        if (!s) return jsonResp(401, { code: "UNAUTHORIZED", message: "Invalid" });
        return jsonResp(200, {
          merchantId: s.merchantId,
          name: s.merchant.name,
          displayName: s.merchant.name,
          email: s.merchant.email,
          authType: "session",
          status: "active",
          expiresAt: new Date(Date.now() + 3600_000).toISOString()
        });
      }

      const s = resolveSession(headers);
      if (!s) return jsonResp(401, { code: "UNAUTHORIZED", message: "Invalid" });

      if (method === "GET" && u.pathname === "/v1/webhook-endpoints") {
        const ep = webhookEndpoints.get(s.merchantId);
        return jsonResp(200, { data: ep ? [ep] : [] });
      }
      if (method === "POST" && u.pathname === "/v1/webhook-endpoints") {
        endpointCreateCount += 1;
        const ep = { id: `ep-${s.merchantId}`, url: body.url, outgoingSecret: `whsec-${s.merchantId}` };
        webhookEndpoints.set(s.merchantId, { id: ep.id, url: ep.url });
        return jsonResp(201, ep);
      }
      if (method === "POST" && u.pathname.endsWith("/rotate-secret")) {
        return jsonResp(200, { outgoingSecret: `whsec-rot-${s.merchantId}` });
      }
      if (method === "GET" && u.pathname === "/v1/balances") {
        const bal = Array.from(payments.values())
          .filter((p) => p.merchantId === s.merchantId && p.status === "captured")
          .reduce((sum, p) => sum + p.amountPaise, 0);
        return jsonResp(200, { merchantPaise: bal, currency: "INR", asOf: new Date().toISOString() });
      }
      if (method === "GET" && u.pathname === "/v1/payments") {
        const data = Array.from(payments.values()).filter((p) => p.merchantId === s.merchantId);
        return jsonResp(200, { data });
      }
      if (method === "POST" && u.pathname === "/v1/payments") {
        const id = `00000000-0000-4000-8000-${String(payments.size + 1).padStart(12, "0")}`;
        const p = {
          id,
          merchantId: s.merchantId,
          status: "authorized",
          amountPaise: body.amountPaise,
          currency: "INR",
          createdAt: new Date().toISOString()
        };
        payments.set(id, p);
        return jsonResp(201, p);
      }
      if (method === "POST" && u.pathname.endsWith("/confirm")) {
        return jsonResp(202, { status: "created" });
      }
      const capMatch = /^\/v1\/payments\/([^/]+)\/capture$/.exec(u.pathname);
      if (method === "POST" && capMatch) {
        const p = payments.get(capMatch[1]);
        if (!p || p.merchantId !== s.merchantId) return jsonResp(404, { code: "NOT_FOUND" });
        p.status = "captured";
        return jsonResp(200, { ...p, feePaise: 0, netPaise: p.amountPaise, updatedAt: new Date().toISOString() });
      }
    }

    if (u.origin === "http://receiver.local:4001") {
      const secMatch = /^\/internal\/merchants\/([^/]+)\/webhook-secret$/.exec(u.pathname);
      if (method === "POST" && secMatch) {
        receiverSecrets.set(decodeURIComponent(secMatch[1]), body.secret);
        return jsonResp(200, { ok: true });
      }
      if (method === "GET" && u.pathname === "/events") {
        return jsonResp(200, { events: webhooks });
      }
    }

    throw new Error(`Unexpected upstream call: ${method} ${url}`);
  };

  return {
    fetchFn,
    merchants,
    sessions,
    webhooks,
    receiverSecrets,
    seenXff,
    getEndpointCreateCount: () => endpointCreateCount
  };
}

describe("normal-mode merchant login, isolation, CSRF, and X-Forwarded-For", () => {
  it("enforces HttpOnly SameSite=Strict cookie, webhook-once, isolation, expiry, disabled merchant, logout, XFF overwrite, and CSRF", async () => {
    const upstream = makeUpstreamFake();
    const { app, close } = createDashboardApp({ config: BASE_CONFIG, fetchFn: upstream.fetchFn });
    const { server, baseUrl } = await startServer(app);

    try {
      // Cross-site POSTs rejected (Origin mismatch and Sec-Fetch-Site: cross-site)
      const csrfOrigin = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://attacker.example" },
        body: JSON.stringify({ email: "a@example.com", password: "password-123" })
      });
      expect(csrfOrigin.status).toBe(403);
      expect((await csrfOrigin.json()).code).toBe("CSRF_REJECTED");

      const csrfFetchSite = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" },
        body: JSON.stringify({ email: "a@example.com", password: "password-123" })
      });
      expect(csrfFetchSite.status).toBe(403);

      // Sign up Merchant A with spoofed X-Forwarded-For -> must be overwritten with direct socket IP (127.0.0.1)
      const sA = await fetch(`${baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.77, 203.0.113.88"
        },
        body: JSON.stringify({
          businessName: "Merchant A",
          email: "a@example.com",
          password: "password-alpha-123"
        })
      });
      expect(sA.status).toBe(201);
      const sAJson = await sA.json();
      expect("sessionToken" in sAJson).toBe(false);
      expect(sAJson.webhookReady).toBe(true);
      const setCookieA = sA.headers.get("set-cookie") ?? "";
      expect(setCookieA).toContain("HttpOnly");
      expect(setCookieA).toContain("SameSite=Strict");
      expect(setCookieA).not.toContain("; Secure");
      const cookieA = setCookieA.split(";")[0];

      const signupXff = upstream.seenXff.find((e) => e.path === "/v1/auth/signup");
      expect(signupXff.xff).toBe("127.0.0.1");
      expect(upstream.receiverSecrets.get(sAJson.merchantId)).toBe(`whsec-${sAJson.merchantId}`);
      expect(upstream.getEndpointCreateCount()).toBe(1);

      // Second login for Merchant A does NOT register webhook again ("once")
      const lA = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "a@example.com", password: "password-alpha-123" })
      });
      expect(lA.status).toBe(200);
      expect(upstream.getEndpointCreateCount()).toBe(1);

      // Sign up Merchant B
      const sB = await fetch(`${baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessName: "Merchant B",
          email: "b@example.com",
          password: "password-beta-123"
        })
      });
      expect(sB.status).toBe(201);
      const sBJson = await sB.json();
      const cookieB = (sB.headers.get("set-cookie") ?? "").split(";")[0];

      // Merchant A creates payment; Merchant B CANNOT capture it (404)
      const pA = await fetch(`${baseUrl}/api/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieA, "X-Forwarded-For": "10.9.9.9" },
        body: JSON.stringify({ amountRupees: 100, scenario: "success" })
      });
      expect(pA.status).toBe(201);
      const pAJson = await pA.json();
      const createPayXff = upstream.seenXff.filter((e) => e.path === "/v1/payments").pop();
      expect(createPayXff.xff).toBe("127.0.0.1");

      const crossCap = await fetch(`${baseUrl}/api/payments/${pAJson.id}/capture`, {
        method: "POST",
        headers: { Cookie: cookieB }
      });
      expect(crossCap.status).toBe(404);

      // Webhook isolation: event for A and event missing merchantId must NOT leak to B
      upstream.webhooks.push(
        { eventId: "w-a", eventType: "payment.created", signatureVerified: true, receivedAt: "t1", payload: { merchantId: sAJson.merchantId, paymentId: pAJson.id } },
        { eventId: "w-orphan", eventType: "payment.created", signatureVerified: true, receivedAt: "t2", payload: { paymentId: "orphan" } }
      );
      const streamB = await fetch(`${baseUrl}/api/stream`, { headers: { Cookie: cookieB } });
      expect(streamB.status).toBe(200);
      const readerB = streamB.body.getReader();
      const { value: chunkB } = await readerB.read();
      const textB = new TextDecoder().decode(chunkB);
      await readerB.cancel();
      expect(textB).not.toContain("w-a");
      expect(textB).not.toContain("w-orphan");
      expect(textB).not.toContain(pAJson.id);

      // Disable Merchant A -> next dashboard call returns 401 and clears cookie
      upstream.merchants.get(sAJson.merchantId).disabled = true;
      const disabledCall = await fetch(`${baseUrl}/api/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieA },
        body: JSON.stringify({ amountRupees: 10, scenario: "success" })
      });
      expect(disabledCall.status).toBe(401);
      expect((disabledCall.headers.get("set-cookie") ?? "")).toContain("Max-Age=0");

      // Expire Merchant B session -> /api/stream returns 401 and clears cookie
      for (const s of upstream.sessions.values()) {
        if (s.merchantId === sBJson.merchantId) s.expired = true;
      }
      const expiredStream = await fetch(`${baseUrl}/api/stream`, { headers: { Cookie: cookieB } });
      expect(expiredStream.status).toBe(401);
      expect((expiredStream.headers.get("set-cookie") ?? "")).toContain("Max-Age=0");

      // Logout clears cookie cleanly
      const lo = await fetch(`${baseUrl}/api/auth/logout`, {
        method: "POST",
        headers: { Cookie: cookieB }
      });
      expect(lo.status).toBe(200);
      expect((lo.headers.get("set-cookie") ?? "")).toContain("SameSite=Strict");
      expect((lo.headers.get("set-cookie") ?? "")).toContain("Max-Age=0");
      expect((lo.headers.get("set-cookie") ?? "")).not.toContain("; Secure");
    } finally {
      close();
      await new Promise((r) => server.close(r));
    }
  });

  it("rejects signup with 403 when PAYMENTS_AUTH_SIGNUP_ENABLED=false", async () => {
    const upstream = makeUpstreamFake();
    const { app, close } = createDashboardApp({
      config: { ...BASE_CONFIG, signupEnabled: false },
      fetchFn: upstream.fetchFn
    });
    const { server, baseUrl } = await startServer(app);
    try {
      const res = await fetch(`${baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ businessName: "No", email: "no@example.com", password: "password-12345" })
      });
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe("SIGNUP_DISABLED");

      const sess = await fetch(`${baseUrl}/api/auth/session`);
      const json = await sess.json();
      expect(json.active).toBe(false);
      expect(json.signupEnabled).toBe(false);
    } finally {
      close();
      await new Promise((r) => server.close(r));
    }
  });

  it("rate-limits GET /api/auth/session", async () => {
    const upstream = makeUpstreamFake();
    const { app, close } = createDashboardApp({
      config: { ...BASE_CONFIG, rateLimitPerMinute: 2 },
      fetchFn: upstream.fetchFn
    });
    const { server, baseUrl } = await startServer(app);
    try {
      expect((await fetch(`${baseUrl}/api/auth/session`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/auth/session`)).status).toBe(200);
      const limited = await fetch(`${baseUrl}/api/auth/session`);
      expect(limited.status).toBe(429);
      expect((await limited.json()).code).toBe("RATE_LIMIT_EXCEEDED");
    } finally {
      close();
      await new Promise((r) => server.close(r));
    }
  });

  it("sets Secure on login and signup cookies and clears with Secure when cookieSecure=true", async () => {
    const upstream = makeUpstreamFake();
    const { app, close } = createDashboardApp({
      config: { ...BASE_CONFIG, cookieSecure: true },
      fetchFn: upstream.fetchFn
    });
    const { server, baseUrl } = await startServer(app);
    try {
      const signup = await fetch(`${baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessName: "Secure Corp",
          email: "secure@example.com",
          password: "secure-password-1234"
        })
      });
      expect(signup.status).toBe(201);
      const signupJson = await signup.json();
      const signupCookie = signup.headers.get("set-cookie") ?? "";
      expect(signupCookie).toContain("HttpOnly");
      expect(signupCookie).toContain("SameSite=Strict");
      expect(signupCookie).toContain("; Secure");

      const login = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "secure@example.com",
          password: "secure-password-1234"
        })
      });
      expect(login.status).toBe(200);
      const loginCookie = login.headers.get("set-cookie") ?? "";
      expect(loginCookie).toContain("HttpOnly");
      expect(loginCookie).toContain("SameSite=Strict");
      expect(loginCookie).toContain("; Secure");
      const pair = loginCookie.split(";")[0];

      // Logout clears with Secure
      const logout = await fetch(`${baseUrl}/api/auth/logout`, {
        method: "POST",
        headers: { Cookie: pair }
      });
      expect(logout.status).toBe(200);
      const logoutCookie = logout.headers.get("set-cookie") ?? "";
      expect(logoutCookie).toContain("Max-Age=0");
      expect(logoutCookie).toContain("; Secure");

      // Revoked/disabled session clear via clearAuthCookie includes Secure
      const signupPair = signupCookie.split(";")[0];
      upstream.merchants.get(signupJson.merchantId).disabled = true;
      const disabledCall = await fetch(`${baseUrl}/api/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: signupPair },
        body: JSON.stringify({ amountRupees: 10, scenario: "success" })
      });
      expect(disabledCall.status).toBe(401);
      const clearHeader = disabledCall.headers.get("set-cookie") ?? "";
      expect(clearHeader).toContain("Max-Age=0");
      expect(clearHeader).toContain("; Secure");
    } finally {
      close();
      await new Promise((r) => server.close(r));
    }
  });
});
