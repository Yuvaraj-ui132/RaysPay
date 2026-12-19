import { createHmac, timingSafeEqual } from "node:crypto";
import http from "node:http";

const SIG_RE = /^sha256=[0-9a-f]{64}$/;
const MAX_BODY_BYTES = 1024 * 1024;

export function signOutgoing(secret, timestampMs, eventId, rawBodyBuffer) {
  const mac = createHmac("sha256", secret);
  mac.update(`${timestampMs}.${eventId}.`, "utf8");
  mac.update(rawBodyBuffer);
  return `sha256=${mac.digest("hex")}`;
}

export function verifyWebhookSignature({
  secret,
  timestampHeader,
  eventIdHeader,
  signatureHeader,
  rawBodyBuffer,
  toleranceMs = 300_000,
  nowMs = Date.now()
}) {
  if (!timestampHeader || !eventIdHeader || !signatureHeader) {
    return { ok: false, reason: "missing_headers" };
  }
  const tsStr = String(timestampHeader).trim();
  if (!/^\d+$/.test(tsStr)) {
    return { ok: false, reason: "invalid_timestamp" };
  }
  const tsNum = Number(tsStr);
  if (!Number.isSafeInteger(tsNum) || Math.abs(nowMs - tsNum) > toleranceMs) {
    return { ok: false, reason: "stale_timestamp" };
  }
  const sigStr = String(signatureHeader).trim().toLowerCase();
  if (!SIG_RE.test(sigStr)) {
    return { ok: false, reason: "invalid_signature_format" };
  }
  const expectedHex = signOutgoing(secret, tsStr, String(eventIdHeader), rawBodyBuffer).slice(7);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const receivedBuf = Buffer.from(sigStr.slice(7), "hex");
  if (expectedBuf.length !== receivedBuf.length || !timingSafeEqual(expectedBuf, receivedBuf)) {
    return { ok: false, reason: "signature_mismatch" };
  }
  return { ok: true, timestampMs: tsNum };
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body, "utf8")
  });
  res.end(body);
}

function readRawBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(Object.assign(new Error("Payload too large"), { code: "TOO_LARGE" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export function createReceiverServer({
  signingSecret,
  maxEvents = 1000,
  toleranceMs = 300_000,
  now = Date.now
}) {
  if (!signingSecret || signingSecret.length < 24 || signingSecret.toLowerCase() === "change-me") {
    throw new Error("Fail-closed: OUTGOING_SIGNING_SECRET must be >= 24 chars and not 'change-me'");
  }
  if (!Number.isInteger(maxEvents) || maxEvents < 1) {
    throw new Error("RECEIVER_MAX_EVENTS must be an integer >= 1");
  }

  const events = [];

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0];

    if (req.method === "GET" && urlPath === "/health") {
      return sendJson(res, 200, { status: "UP", service: "rayspay-merchant-receiver" });
    }

    if (req.method === "GET" && urlPath === "/events") {
      return sendJson(res, 200, { events });
    }

    if (req.method === "POST" && (urlPath === "/webhooks" || urlPath === "/")) {
      let rawBody;
      try {
        rawBody = await readRawBody(req, MAX_BODY_BYTES);
      } catch (err) {
        if (err?.code === "TOO_LARGE") {
          return sendJson(res, 413, { code: "PAYLOAD_TOO_LARGE", message: "Body exceeds 1 MB" });
        }
        return sendJson(res, 400, { code: "READ_ERROR", message: "Could not read body" });
      }

      const check = verifyWebhookSignature({
        secret: signingSecret,
        timestampHeader: req.headers["x-hookmend-timestamp"],
        eventIdHeader: req.headers["x-hookmend-event-id"],
        signatureHeader: req.headers["x-hookmend-signature"],
        rawBodyBuffer: rawBody,
        toleranceMs,
        nowMs: now()
      });

      if (!check.ok) {
        return sendJson(res, 401, { code: "INVALID_SIGNATURE", message: check.reason });
      }

      let payload;
      try {
        payload = JSON.parse(rawBody.toString("utf8"));
      } catch {
        return sendJson(res, 400, { code: "INVALID_JSON", message: "Body must be valid JSON" });
      }

      const record = {
        eventId: String(req.headers["x-hookmend-event-id"]),
        eventType: String(req.headers["x-hookmend-event-type"] ?? payload?.event ?? "unknown"),
        attempt: Number(req.headers["x-hookmend-attempt"] ?? 1),
        timestampMs: check.timestampMs,
        signatureVerified: true,
        receivedAt: new Date(now()).toISOString(),
        payload
      };

      while (events.length >= maxEvents) {
        events.shift();
      }
      events.push(record);

      return sendJson(res, 200, { ok: true, eventId: record.eventId });
    }

    return sendJson(res, 404, { code: "NOT_FOUND", message: "Not found" });
  });

  return { server, events };
}
