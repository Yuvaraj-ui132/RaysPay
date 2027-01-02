// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import React from "react";
import { createDashboardApp } from "../server/app.js";
import PaymentLinksView, { describeLinkStatus } from "../src/components/PaymentLinksView.jsx";

const BASE_CONFIG = {
  port: 3001,
  paymentsBaseUrl: "http://payments.test",
  receiverBaseUrl: "http://receiver.test",
  webhookTargetUrl: "http://receiver.test/webhooks",
  paymentsAdminToken: "admin-token-at-least-24-chars-long",
  receiverAdminToken: "receiver-token-at-least-24-chars-long",
  signupEnabled: true,
  cookieSecure: false,
  sessionCookieMaxAgeSeconds: 3600,
  pollIntervalMs: 60000,
  keepAliveMs: 60000,
  maxSseClients: 10,
  rateLimitPerMinute: 120,
  upstreamTimeoutMs: 2000,
  allowedHosts: ["localhost", "127.0.0.1"],
  demoMode: false,
  demoSessionTtlMs: 30 * 60 * 1000,
  demoMaxActiveSessions: 5,
  demoMaxPaymentsPerSession: 20,
  demoMaxPaymentLinksPerSession: 10,
  demoMaxAmountRupees: 1000,
  demoCreateSessionLimitPerIp: 20,
  demoCreateSessionWindowMs: 60000,
  demoCleanupIntervalMs: 60000
};

function startServer(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function makeFakeLinksUpstream() {
  const links = new Map(); // id -> link
  let seq = 0;

  async function fetchFn(url, opts = {}) {
    const u = new URL(url);
    const auth = opts.headers?.Authorization ?? "";
    const merchantId = auth.startsWith("Bearer ") ? auth.slice(7) : "anon";

    if (u.pathname === "/v1/payment-links" && (!opts.method || opts.method === "GET")) {
      const rows = [...links.values()].filter((l) => l.merchantId === merchantId);
      return new Response(JSON.stringify({ data: rows.map(({ merchantId: _m, ...rest }) => rest) }), { status: 200 });
    }
    if (u.pathname === "/v1/payment-links" && opts.method === "POST") {
      const body = JSON.parse(opts.body);
      seq += 1;
      const id = `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
      const publicId = `pl_${String(seq).padStart(43, "a")}`;
      const item = {
        merchantId,
        id,
        public_id: publicId,
        url: `http://127.0.0.1:3002/p/${publicId}`,
        amount: body.amount,
        currency: "INR",
        description: body.description,
        fee_payer: body.fee_payer,
        status: "active",
        expires_at: body.expires_at ?? new Date(Date.now() + 7 * 86400_000).toISOString(),
        deactivated_at: null,
        paid_payment_id: null,
        created_at: new Date().toISOString()
      };
      links.set(id, item);
      const { merchantId: _m, ...pub } = item;
      return new Response(JSON.stringify(pub), { status: 201 });
    }
    const deactMatch = /^\/v1\/payment-links\/([^/]+)\/deactivate$/.exec(u.pathname);
    if (deactMatch && opts.method === "POST") {
      const item = links.get(deactMatch[1]);
      if (!item || item.merchantId !== merchantId) {
        return new Response(JSON.stringify({ code: "NOT_FOUND", message: "Payment link not found" }), { status: 404 });
      }
      if (item.status === "paid") {
        return new Response(JSON.stringify({ code: "PAYMENT_LINK_ALREADY_PAID", message: "Already paid" }), { status: 409 });
      }
      item.status = "deactivated";
      item.deactivated_at = new Date().toISOString();
      const { merchantId: _m, ...pub } = item;
      return new Response(JSON.stringify(pub), { status: 200 });
    }
    if (u.pathname === "/v1/payments" && (!opts.method || opts.method === "GET")) {
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }
    if (u.pathname === "/events") {
      return new Response(JSON.stringify({ events: [] }), { status: 200 });
    }
    return new Response(JSON.stringify({ code: "NOT_FOUND" }), { status: 404 });
  }

  return { fetchFn, links };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Payment links BFF routes (normal & demo mode)", () => {
  it("supports create, list, deactivate, validation, and isolation in normal mode", async () => {
    const up = makeFakeLinksUpstream();
    const { app, close } = createDashboardApp({
      config: BASE_CONFIG,
      merchantState: { merchantId: "m-1", apiKey: "rk_test_merchant_one" },
      fetchFn: up.fetchFn
    });
    const { server, baseUrl } = await startServer(app);
    try {
      // Validation checks
      expect((await fetch(`${baseUrl}/api/payment-links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountRupees: 0, description: "Bad", feePayer: "merchant" })
      })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/payment-links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountRupees: 100, description: "   ", feePayer: "merchant" })
      })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/payment-links/not-a-uuid/deactivate`, { method: "POST" })).status).toBe(400);

      // Create & list
      const createdRes = await fetch(`${baseUrl}/api/payment-links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountRupees: 250, description: "Workshop Seat", feePayer: "customer" })
      });
      expect(createdRes.status).toBe(201);
      const created = await createdRes.json();
      expect(created.amountPaise).toBe(25000);
      expect(created.feePayer).toBe("customer");
      expect(created.status).toBe("active");

      const listRes = await fetch(`${baseUrl}/api/payment-links`);
      expect(listRes.status).toBe(200);
      const list = await listRes.json();
      expect(list.data).toHaveLength(1);
      expect(list.data[0].id).toBe(created.id);

      // Deactivate
      const deactRes = await fetch(`${baseUrl}/api/payment-links/${created.id}/deactivate`, { method: "POST" });
      expect(deactRes.status).toBe(200);
      expect((await deactRes.json()).status).toBe("deactivated");
    } finally {
      close();
      await new Promise((r) => server.close(r));
    }
  });

  it("enforces demo amount cap, 10-link limit per session, and visitor isolation in demo mode", async () => {
    const up = makeFakeLinksUpstream();
    let seq = 0;
    const { app, close } = createDashboardApp({
      config: { ...BASE_CONFIG, demoMode: true, demoMaxAmountRupees: 500, demoMaxPaymentLinksPerSession: 10 },
      fetchFn: up.fetchFn,
      demoBootstrapFn: async () => {
        seq += 1;
        return { merchantId: `demo-m-${seq}`, apiKey: `rk_test_demo_${seq}`, webhookEndpointId: `ep-${seq}` };
      },
      demoCleanupFn: async () => {}
    });
    const { server, baseUrl } = await startServer(app);
    try {
      const s1 = await fetch(`${baseUrl}/api/demo/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const cookie1 = (s1.headers.get("set-cookie") ?? "").split(";")[0];
      const s2 = await fetch(`${baseUrl}/api/demo/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const cookie2 = (s2.headers.get("set-cookie") ?? "").split(";")[0];

      // Over demo amount cap -> 400
      const overCap = await fetch(`${baseUrl}/api/payment-links`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie1 },
        body: JSON.stringify({ amountRupees: 501, description: "Too big", feePayer: "merchant" })
      });
      expect(overCap.status).toBe(400);

      // Create 10 links for visitor 1
      let firstId = null;
      for (let i = 1; i <= 10; i++) {
        const res = await fetch(`${baseUrl}/api/payment-links`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie1 },
          body: JSON.stringify({ amountRupees: 100, description: `Link ${i}`, feePayer: "merchant" })
        });
        expect(res.status).toBe(201);
        const json = await res.json();
        if (i === 1) firstId = json.id;
        expect(json.paymentLinkCount).toBe(i);
        expect(json.maxPaymentLinks).toBe(10);
      }

      // 11th link -> 429 DEMO_PAYMENT_LINK_LIMIT_REACHED
      const eleventh = await fetch(`${baseUrl}/api/payment-links`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie1 },
        body: JSON.stringify({ amountRupees: 100, description: "Link 11", feePayer: "merchant" })
      });
      expect(eleventh.status).toBe(429);
      expect((await eleventh.json()).code).toBe("DEMO_PAYMENT_LINK_LIMIT_REACHED");

      // Visitor 2 cannot see or deactivate Visitor 1's links
      const list2 = await (await fetch(`${baseUrl}/api/payment-links`, { headers: { Cookie: cookie2 } })).json();
      expect(list2.data).toHaveLength(0);
      const crossDeact = await fetch(`${baseUrl}/api/payment-links/${firstId}/deactivate`, {
        method: "POST",
        headers: { Cookie: cookie2 }
      });
      expect(crossDeact.status).toBe(404);
    } finally {
      close();
      await new Promise((r) => server.close(r));
    }
  });
});

describe("PaymentLinksView component", () => {
  it("uses plain status wording, shows paid payment, confirms deactivation, and has zero inline styles", async () => {
    expect(describeLinkStatus("active").label).toBe("Ready to pay");
    expect(describeLinkStatus("payment_pending").label).toBe("Payment in progress");
    expect(describeLinkStatus("paid").label).toBe("Paid");
    expect(describeLinkStatus("expired").label).toBe("Expired");
    expect(describeLinkStatus("deactivated").label).toBe("Deactivated");

    const fetchMock = vi.fn(async (url, opts) => {
      if (url === "/api/payment-links" && !opts?.method) {
        return {
          ok: true,
          text: async () => JSON.stringify({
            data: [
              {
                id: "00000000-0000-4000-8000-000000000001",
                url: "http://127.0.0.1:3002/p/pl_one",
                amountPaise: 25000,
                description: "Design Deposit",
                feePayer: "customer",
                status: "active",
                expiresAt: "2027-01-10T00:00:00Z",
                paidPaymentId: null
              },
              {
                id: "00000000-0000-4000-8000-000000000002",
                url: "http://127.0.0.1:3002/p/pl_two",
                amountPaise: 50000,
                description: "Paid Invoice",
                feePayer: "merchant",
                status: "paid",
                expiresAt: "2027-01-10T00:00:00Z",
                paidPaymentId: "99999999-9999-4999-8999-999999999999"
              }
            ]
          })
        };
      }
      if (url.endsWith("/deactivate")) {
        return {
          ok: true,
          text: async () => JSON.stringify({
            id: "00000000-0000-4000-8000-000000000001",
            url: "http://127.0.0.1:3002/p/pl_one",
            amountPaise: 25000,
            description: "Design Deposit",
            feePayer: "customer",
            status: "deactivated",
            expiresAt: "2027-01-10T00:00:00Z",
            paidPaymentId: null
          })
        };
      }
      return { ok: false, status: 404, text: async () => "{}" };
    });
    vi.stubGlobal("fetch", fetchMock);

    const onOpenPayment = vi.fn();
    const { container } = render(
      <PaymentLinksView
        isDemoMode={false}
        maxAmountRupees={100000}
        onOpenPayment={onOpenPayment}
      />
    );

    expect(await screen.findByText("Design Deposit")).toBeTruthy();
    expect(screen.getByText("Ready to pay")).toBeTruthy();
    expect(screen.getByText("Paid")).toBeTruthy();
    expect(container.querySelectorAll("[style]").length).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "99999999-9999-4999-8999-999999999999" }));
    expect(onOpenPayment).toHaveBeenCalledWith("99999999-9999-4999-8999-999999999999");

    fireEvent.click(screen.getByRole("button", { name: "Deactivate" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Deactivate link" }));
    await waitFor(() => expect(screen.getByText("Deactivated")).toBeTruthy());
  });
});
