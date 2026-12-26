import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createReceiverServer, isAllowedHost, signOutgoing } from "../src/app.js";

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

function rawRequestWithHost(port, method, reqPath, hostHeader, body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const headers = { ...extraHeaders };
    if (hostHeader !== undefined) {
      headers.Host = hostHeader;
    }
    const req = http.request(
      { hostname: "127.0.0.1", port, path: reqPath, method, headers },
      (res) => {
        let data = "";
        res.on("data", (c) => {
          data += c.toString("utf8");
        });
        res.on("end", () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

const SECRET = "receiver-test-signing-secret-at-least-24-chars";

async function start(opts = {}) {
  const ctx = createReceiverServer({ signingSecret: SECRET, ...opts });
  await new Promise((resolve) => ctx.server.listen(0, "127.0.0.1", resolve));
  const addr = ctx.server.address();
  return {
    url: `http://127.0.0.1:${addr.port}`,
    events: ctx.events,
    stop: () => new Promise((resolve) => ctx.server.close(resolve))
  };
}

function makeSignedRequest(payload, { secret = SECRET, ts = String(Date.now()), eventId = "evt-1", eventType = "payment.created", sigOverride } = {}) {
  const raw = Buffer.from(JSON.stringify(payload), "utf8");
  const sig = sigOverride ?? signOutgoing(secret, ts, eventId, raw);
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hookmend-timestamp": ts,
      "x-hookmend-event-id": eventId,
      "x-hookmend-event-type": eventType,
      "x-hookmend-attempt": "1",
      "x-hookmend-signature": sig
    },
    body: raw
  };
}

describe("merchant-receiver", () => {
  let srv;

  afterEach(async () => {
    if (srv) {
      await srv.stop();
      srv = undefined;
    }
  });

  it("fails closed when signing secret is missing, short, or change-me", () => {
    expect(() => createReceiverServer({ signingSecret: "" })).toThrow();
    expect(() => createReceiverServer({ signingSecret: "change-me" })).toThrow();
    expect(() => createReceiverServer({ signingSecret: "short" })).toThrow();
  });

  it("accepts valid signed webhooks and exposes them on GET /events", async () => {
    srv = await start();
    expect((await fetch(`${srv.url}/health`)).status).toBe(200);

    const req = makeSignedRequest({ event: "payment.created", paymentId: "p-1" });
    const res = await fetch(`${srv.url}/webhooks`, req);
    expect(res.status).toBe(200);

    const list = await (await fetch(`${srv.url}/events`)).json();
    expect(list.events).toHaveLength(1);
    expect(list.events[0].eventId).toBe("evt-1");
    expect(list.events[0].eventType).toBe("payment.created");
    expect(list.events[0].signatureVerified).toBe(true);
  });

  it("rejects missing, bad, wrong-secret, and stale signatures with 401", async () => {
    srv = await start();
    const payload = { event: "payment.captured", paymentId: "p-2" };

    expect((await fetch(`${srv.url}/webhooks`, { method: "POST", body: JSON.stringify(payload) })).status).toBe(401);
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payload, { sigOverride: `sha256=${"ab".repeat(32)}` }))).status).toBe(401);
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payload, { secret: "wrong-secret-at-least-24-characters-long" }))).status).toBe(401);
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payload, { ts: String(Date.now() - 600_000) }))).status).toBe(401);
    expect(srv.events).toHaveLength(0);
  });

  it("enforces bounded FIFO event storage", async () => {
    srv = await start({ maxEvents: 3 });
    for (let i = 1; i <= 5; i++) {
      const res = await fetch(
        `${srv.url}/webhooks`,
        makeSignedRequest({ event: "payment.created", seq: i }, { eventId: `evt-${i}` })
      );
      expect(res.status).toBe(200);
    }
    const list = await (await fetch(`${srv.url}/events`)).json();
    expect(list.events.map((e) => e.eventId)).toEqual(["evt-3", "evt-4", "evt-5"]);
  });

  it("allows loopback and Docker service Host headers and rejects unknown Host headers with 403", async () => {
    expect(isAllowedHost("localhost:4001")).toBe(true);
    expect(isAllowedHost("127.0.0.1:4001")).toBe(true);
    expect(isAllowedHost("[::1]:4001")).toBe(true);
    expect(isAllowedHost("merchant-receiver:4001")).toBe(true);
    expect(isAllowedHost("merchant-receiver")).toBe(true);
    expect(isAllowedHost("attacker.example:4001")).toBe(false);
    expect(isAllowedHost("merchant-receiver.evil.example")).toBe(false);
    expect(isAllowedHost("localhost@evil.example")).toBe(false);
    expect(isAllowedHost("")).toBe(false);

    srv = await start();
    const port = Number(new URL(srv.url).port);

    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, "merchant-receiver:4001"]) {
      const health = await rawRequestWithHost(port, "GET", "/health", host);
      expect(health.status).toBe(200);
      const ev = await rawRequestWithHost(port, "GET", "/events", host);
      expect(ev.status).toBe(200);
    }

    const signed = makeSignedRequest({ event: "payment.created", paymentId: "p-9" });
    const badWebhook = await rawRequestWithHost(port, "POST", "/webhooks", "evil.example", signed.body, signed.headers);
    expect(badWebhook.status).toBe(403);
    expect(badWebhook.body).toContain("INVALID_HOST");
    expect(srv.events).toHaveLength(0);

    const badHealth = await rawRequestWithHost(port, "GET", "/health", "evil.example:4001");
    expect(badHealth.status).toBe(403);
    const badEvents = await rawRequestWithHost(port, "GET", "/events", "127.0.0.1.nip.io:4001");
    expect(badEvents.status).toBe(403);
    const emptyHost = await rawSocketGet(port, "/health", "Host: ");
    expect([400, 403]).toContain(emptyHost.status);
    const missingHost = await rawSocketGet(port, "/health", null);
    expect([400, 403]).toContain(missingHost.status);

    // Valid Docker internal webhook delivery Host header still succeeds
    const goodWebhook = await rawRequestWithHost(port, "POST", "/webhooks", "merchant-receiver:4001", signed.body, signed.headers);
    expect(goodWebhook.status).toBe(200);
    expect(srv.events).toHaveLength(1);
  });
});
