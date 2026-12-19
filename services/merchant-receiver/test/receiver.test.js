import { afterEach, describe, expect, it } from "vitest";
import { createReceiverServer, signOutgoing } from "../src/app.js";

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
});
