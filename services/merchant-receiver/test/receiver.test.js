import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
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

const ADMIN_TOKEN = "receiver-test-admin-token-at-least-24-chars";
const MERCHANT_A = "11111111-1111-4111-8111-111111111111";
const MERCHANT_B = "22222222-2222-4222-8222-222222222222";
const SECRET_A = "merchant-a-outgoing-secret-at-least-24-bytes";
const SECRET_B = "merchant-b-outgoing-secret-at-least-24-bytes";
const SECRET_A_ROTATED = "merchant-a-rotated-secret-at-least-24-bytes!!";
const SHARED_GLOBAL = "shared-global-secret-must-never-be-accepted-here";

async function start(opts = {}) {
  const ctx = createReceiverServer({ adminToken: ADMIN_TOKEN, ...opts });
  await new Promise((resolve) => ctx.server.listen(0, "127.0.0.1", resolve));
  const addr = ctx.server.address();
  return {
    url: `http://127.0.0.1:${addr.port}`,
    events: ctx.events,
    stop: () => new Promise((resolve) => ctx.server.close(resolve))
  };
}

async function registerSecret(url, merchantId, secret, token = ADMIN_TOKEN) {
  return fetch(`${url}/internal/merchants/${merchantId}/webhook-secret`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-receiver-admin-token": token
    },
    body: JSON.stringify({ secret })
  });
}

function makeSignedRequest(
  payload,
  { secret, ts = String(Date.now()), eventId = "evt-1", eventType = "payment.created", sigOverride } = {}
) {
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
  let tmpDir;

  afterEach(async () => {
    if (srv) {
      await srv.stop();
      srv = undefined;
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = undefined;
    }
  });

  it("fails closed when admin token is missing, short, or change-me", () => {
    expect(() => createReceiverServer({ adminToken: "" })).toThrow();
    expect(() => createReceiverServer({ adminToken: "change-me" })).toThrow();
    expect(() => createReceiverServer({ adminToken: "short" })).toThrow();
  });

  it("requires auth and valid input on secret registration and never exposes secrets", async () => {
    srv = await start();
    expect((await registerSecret(srv.url, MERCHANT_A, SECRET_A, "")).status).toBe(401);
    expect((await registerSecret(srv.url, MERCHANT_A, SECRET_A, "wrong-admin-token-at-least-24-chars")).status).toBe(401);
    expect((await registerSecret(srv.url, "not-a-uuid", SECRET_A)).status).toBe(400);
    expect((await registerSecret(srv.url, MERCHANT_A, "short")).status).toBe(400);

    const okRes = await registerSecret(srv.url, MERCHANT_A, SECRET_A);
    expect(okRes.status).toBe(200);
    const okText = await okRes.text();
    expect(okText).not.toContain(SECRET_A);
    expect(okText).not.toContain(ADMIN_TOKEN);

    expect((await fetch(`${srv.url}/internal/merchants/${MERCHANT_A}/webhook-secret`)).status).toBe(404);
  });

  it("isolates secrets per merchant with no shared secret fallback", async () => {
    srv = await start();
    expect((await registerSecret(srv.url, MERCHANT_A, SECRET_A)).status).toBe(200);
    expect((await registerSecret(srv.url, MERCHANT_B, SECRET_B)).status).toBe(200);

    const payloadA = { event: "payment.created", paymentId: "p-a", merchantId: MERCHANT_A };
    const payloadB = { event: "payment.created", paymentId: "p-b", merchantId: MERCHANT_B };
    const payloadUnknown = { event: "payment.created", paymentId: "p-u", merchantId: "33333333-3333-4333-8333-333333333333" };

    // Valid per-merchant signatures succeed
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payloadA, { secret: SECRET_A, eventId: "evt-a" }))).status).toBe(200);
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payloadB, { secret: SECRET_B, eventId: "evt-b" }))).status).toBe(200);

    // Merchant A's secret cannot sign for Merchant B
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payloadB, { secret: SECRET_A, eventId: "evt-cross" }))).status).toBe(401);
    // Shared/global secret is never accepted
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payloadA, { secret: SHARED_GLOBAL, eventId: "evt-global" }))).status).toBe(401);
    // Unknown or missing merchantId is rejected
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payloadUnknown, { secret: SECRET_A, eventId: "evt-u" }))).status).toBe(401);
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest({ event: "payment.created" }, { secret: SECRET_A, eventId: "evt-nom" }))).status).toBe(401);
    // Missing, bad format, and stale timestamps rejected
    expect((await fetch(`${srv.url}/webhooks`, { method: "POST", body: JSON.stringify(payloadA) })).status).toBe(401);
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payloadA, { sigOverride: `sha256=${"ab".repeat(32)}` }))).status).toBe(401);
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payloadA, { secret: SECRET_A, ts: String(Date.now() - 600_000) }))).status).toBe(401);

    const listText = await (await fetch(`${srv.url}/events`)).text();
    expect(listText).not.toContain(SECRET_A);
    expect(listText).not.toContain(SECRET_B);
    const list = JSON.parse(listText);
    expect(list.events.map((e) => e.eventId)).toEqual(["evt-a", "evt-b"]);
  });

  it("supports rotation and persists secrets across restarts", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayspay-recv-"));
    const secretsFile = path.join(tmpDir, "merchant-secrets.json");

    srv = await start({ secretsFile });
    expect((await registerSecret(srv.url, MERCHANT_A, SECRET_A)).status).toBe(200);
    // Rotate secret -> old rejected, new accepted
    expect((await registerSecret(srv.url, MERCHANT_A, SECRET_A_ROTATED)).status).toBe(200);

    const payloadA = { event: "payment.captured", paymentId: "p-rot", merchantId: MERCHANT_A };
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payloadA, { secret: SECRET_A, eventId: "evt-old" }))).status).toBe(401);
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payloadA, { secret: SECRET_A_ROTATED, eventId: "evt-new" }))).status).toBe(200);

    // Simulate restart with the same secretsFile
    await srv.stop();
    srv = await start({ secretsFile });

    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payloadA, { secret: SECRET_A, eventId: "evt-old-2" }))).status).toBe(401);
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payloadA, { secret: SECRET_A_ROTATED, eventId: "evt-after-restart" }))).status).toBe(200);
    expect(srv.events.map((e) => e.eventId)).toEqual(["evt-after-restart"]);
  });

  it("enforces bounded FIFO event storage", async () => {
    srv = await start({ maxEvents: 3 });
    expect((await registerSecret(srv.url, MERCHANT_A, SECRET_A)).status).toBe(200);
    for (let i = 1; i <= 5; i++) {
      const res = await fetch(
        `${srv.url}/webhooks`,
        makeSignedRequest({ event: "payment.created", merchantId: MERCHANT_A, seq: i }, { secret: SECRET_A, eventId: `evt-${i}` })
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
    expect((await registerSecret(srv.url, MERCHANT_A, SECRET_A)).status).toBe(200);
    const port = Number(new URL(srv.url).port);

    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, "merchant-receiver:4001"]) {
      const health = await rawRequestWithHost(port, "GET", "/health", host);
      expect(health.status).toBe(200);
      const ev = await rawRequestWithHost(port, "GET", "/events", host);
      expect(ev.status).toBe(200);
    }

    const signed = makeSignedRequest({ event: "payment.created", paymentId: "p-9", merchantId: MERCHANT_A }, { secret: SECRET_A });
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

  it("removes a merchant webhook secret via authenticated DELETE and persists the removal", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayspay-recv-del-"));
    const secretsFile = path.join(tmpDir, "merchant-secrets.json");

    srv = await start({ secretsFile });
    expect((await registerSecret(srv.url, MERCHANT_A, SECRET_A)).status).toBe(200);

    // Auth & validation checks
    expect((await fetch(`${srv.url}/internal/merchants/${MERCHANT_A}/webhook-secret`, { method: "DELETE" })).status).toBe(401);
    expect(
      (await fetch(`${srv.url}/internal/merchants/${MERCHANT_A}/webhook-secret`, {
        method: "DELETE",
        headers: { "x-receiver-admin-token": "wrong-token-that-is-long-enough" }
      })).status
    ).toBe(401);
    expect(
      (await fetch(`${srv.url}/internal/merchants/not-a-uuid/webhook-secret`, {
        method: "DELETE",
        headers: { "x-receiver-admin-token": ADMIN_TOKEN }
      })).status
    ).toBe(400);

    // Delete removes the secret and persists to disk
    const delRes = await fetch(`${srv.url}/internal/merchants/${MERCHANT_A}/webhook-secret`, {
      method: "DELETE",
      headers: { "x-receiver-admin-token": ADMIN_TOKEN }
    });
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true, merchantId: MERCHANT_A, removed: true });

    // Deleting again returns removed: false
    const delAgain = await fetch(`${srv.url}/internal/merchants/${MERCHANT_A}/webhook-secret`, {
      method: "DELETE",
      headers: { "x-receiver-admin-token": ADMIN_TOKEN }
    });
    expect(delAgain.status).toBe(200);
    expect(await delAgain.json()).toEqual({ ok: true, merchantId: MERCHANT_A, removed: false });

    // Future webhook for that merchant is rejected (both before and after restart)
    const payload = { event: "payment.captured", paymentId: "p-del", merchantId: MERCHANT_A };
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payload, { secret: SECRET_A, eventId: "evt-del-1" }))).status).toBe(401);
    await srv.stop();
    srv = await start({ secretsFile });
    expect((await fetch(`${srv.url}/webhooks`, makeSignedRequest(payload, { secret: SECRET_A, eventId: "evt-del-2" }))).status).toBe(401);
  });
});
