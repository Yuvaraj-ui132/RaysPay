import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function loadEnv(filePath) {
  const env = {};
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0) env[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
  }
  return env;
}

const ENV_FILE = process.env.RAYSPAY_ENV_FILE || resolve(".env");
const env = loadEnv(ENV_FILE);
const COMPOSE_PROJECT = process.env.COMPOSE_PROJECT_NAME || "";
const COMPOSE_FILES = (process.env.RAYSPAY_COMPOSE_FILES || "infra/docker-compose.yml")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

function composeBaseArgs() {
  const args = ["compose", "--env-file", ENV_FILE];
  if (COMPOSE_PROJECT) args.push("-p", COMPOSE_PROJECT);
  for (const f of COMPOSE_FILES) args.push("-f", f);
  return args;
}

const PAYMENTS_URL = `http://127.0.0.1:${env.PAYMENTS_PORT || 8080}`;
const LEDGER_URL = `http://127.0.0.1:${env.LEDGER_PORT || 8081}`;
const RECEIVER_URL = `http://127.0.0.1:${env.MERCHANT_RECEIVER_PORT || 4001}`;
const ADMIN_TOKEN = env.PAYMENTS_ADMIN_TOKEN;
const RECEIVER_ADMIN_TOKEN = env.RECEIVER_ADMIN_TOKEN;
const OUTGOING_SIGNING_SECRET = env.OUTGOING_SIGNING_SECRET;
const LEDGER_JWT_SECRET = env.JWT_SECRET;
const LEDGER_JWT_ISSUER = env.LEDGERGUARD_SECURITY_JWT_ISSUER || "ledgerguard";
const DB_USER = env.PAYMENTS_DB_USER;
const DB_PASSWORD = env.PAYMENTS_DB_PASSWORD;
const DB_NAME = env.PAYMENTS_DB;
const DB_HOST = env.PAYMENTS_DB_HOST || "postgres";
const DB_PORT = env.PAYMENTS_DB_PORT || "5432";
const DB_SSLMODE = env.PAYMENTS_DB_SSLMODE || "";
const EXTERNAL_CA_CERT_FILE = process.env.EXTERNAL_CA_CERT_FILE || env.EXTERNAL_CA_CERT_FILE || "";
const EXTERNAL_DB_NETWORK = process.env.EXTERNAL_DB_NETWORK || env.EXTERNAL_DB_NETWORK || "";
const PSQL_CLIENT_IMAGE = process.env.RAYSPAY_PSQL_CLIENT_IMAGE || "rayspay-psql-client:pg16";
const USE_EXTERNAL_PG = DB_HOST !== "postgres" || process.env.RAYSPAY_EXTERNAL_DB === "true";

function mintLedgerJwt(sub, roles) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const header = b64({ alg: "HS256", typ: "JWT" });
  const payload = b64({ sub, roles, iss: LEDGER_JWT_ISSUER, iat: now, exp: now + 60 });
  const sig = createHmac("sha256", LEDGER_JWT_SECRET).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

async function httpJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}

function psqlQuery(sql) {
  if (USE_EXTERNAL_PG) {
    const args = ["run", "--rm"];
    if (EXTERNAL_DB_NETWORK) args.push("--network", EXTERNAL_DB_NETWORK);
    args.push("-e", "PGPASSWORD");
    if (DB_SSLMODE) args.push("-e", `PGSSLMODE=${DB_SSLMODE}`);
    if (EXTERNAL_CA_CERT_FILE) {
      args.push("-v", `${EXTERNAL_CA_CERT_FILE}:/etc/ssl/rayspay/ca.crt:ro`);
      args.push("-e", "PGSSLROOTCERT=/etc/ssl/rayspay/ca.crt");
    } else if (DB_SSLMODE === "verify-full" || DB_SSLMODE === "verify-ca") {
      args.push("-e", "PGSSLROOTCERT=system");
    }
    args.push(
      PSQL_CLIENT_IMAGE,
      "psql",
      "-v",
      "ON_ERROR_STOP=1",
      "-h",
      DB_HOST,
      "-p",
      DB_PORT,
      "-U",
      DB_USER,
      "-d",
      DB_NAME,
      "-t",
      "-A",
      "-c",
      sql
    );
    return execFileSync("docker", args, {
      encoding: "utf8",
      env: { ...process.env, PGPASSWORD: DB_PASSWORD }
    }).trim();
  }
  return execFileSync(
    "docker",
    [
      ...composeBaseArgs(),
      "exec",
      "-T",
      "postgres",
      "psql",
      "-U",
      DB_USER,
      "-d",
      DB_NAME,
      "-t",
      "-A",
      "-c",
      sql
    ],
    { encoding: "utf8" }
  ).trim();
}

async function findLedgerAccountByCode(code) {
  const token = mintLedgerJwt("rayspay-payments", ["OPS_MAKER"]);
  for (let page = 0; page < 20; page++) {
    const { status, json } = await httpJson(`${LEDGER_URL}/api/v1/accounts?page=${page}&size=100`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(status, 200, `GET /api/v1/accounts failed with ${status}`);
    for (const acct of json.content || []) {
      if (acct.code === code) return acct;
    }
    if (json.last) return null;
  }
  return null;
}

async function createMerchant() {
  const { status, json } = await httpJson(`${PAYMENTS_URL}/internal/merchants`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Token": ADMIN_TOKEN
    },
    body: JSON.stringify({ name: `E2E Merchant ${randomUUID()}` })
  });
  assert.equal(status, 201, `bootstrap merchant expected 201 got ${status}`);
  return { merchantId: json.merchantId, apiKey: json.apiKey };
}

async function createPayment(apiKey, amountPaise) {
  const { status, json } = await httpJson(`${PAYMENTS_URL}/v1/payments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `e2e-create-${randomUUID()}`
    },
    body: JSON.stringify({ amountPaise, currency: "INR" })
  });
  assert.equal(status, 201, `create payment expected 201 got ${status}`);
  return json.id;
}

async function confirmPayment(apiKey, paymentId, testScenario) {
  const { status, json } = await httpJson(`${PAYMENTS_URL}/v1/payments/${paymentId}/confirm`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `e2e-confirm-${randomUUID()}`
    },
    body: JSON.stringify({ testScenario })
  });
  assert.equal(status, 202, `confirm (${testScenario}) expected 202 got ${status}`);
  assert.equal(json.status, "created");
}

async function waitForStatus(apiKey, paymentId, expectedStatus, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = "unknown";
  while (Date.now() < deadline) {
    const { status, json } = await httpJson(`${PAYMENTS_URL}/v1/payments/${paymentId}`, {
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    assert.equal(status, 200);
    lastStatus = json.status;
    if (lastStatus === expectedStatus) return json;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Payment ${paymentId} stayed in '${lastStatus}', expected '${expectedStatus}'`);
}

function readRandomPicksInSimulator(seed, ids) {
  const script = `
    import { pickRandomScenario } from './src/scenarios.js';
    const weights = { success: 85, insufficient_funds: 8, bank_timeout: 4, duplicate_callback: 3 };
    const ids = ${JSON.stringify(ids)};
    console.log(JSON.stringify(ids.map(id => pickRandomScenario(${JSON.stringify(seed)}, id, weights))));
  `;
  const out = execFileSync(
    "docker",
    [
      ...composeBaseArgs(),
      "exec",
      "-T",
      "simulator",
      "node",
      "--input-type=module",
      "-e",
      script
    ],
    { encoding: "utf8" }
  ).trim();
  return JSON.parse(out);
}

async function registerReceiverSecret(merchantId, secret) {
  const res = await httpJson(`${RECEIVER_URL}/internal/merchants/${merchantId}/webhook-secret`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Receiver-Admin-Token": RECEIVER_ADMIN_TOKEN
    },
    body: JSON.stringify({ secret })
  });
  assert.equal(res.status, 200, `register receiver secret expected 200 got ${res.status}`);
}

function signWebhookForTest(secret, tsMs, eventId, rawBody) {
  const hex = createHmac("sha256", secret)
    .update(`${tsMs}.${eventId}.`, "utf8")
    .update(rawBody)
    .digest("hex");
  return `sha256=${hex}`;
}

async function main() {
  assert.ok(RECEIVER_ADMIN_TOKEN, "RECEIVER_ADMIN_TOKEN must be set in .env");
  const { merchantId, apiKey } = await createMerchant();

  // Register merchant-receiver webhook endpoint for webhook delivery checks
  const epRes = await httpJson(`${PAYMENTS_URL}/v1/webhook-endpoints`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `e2e-wh-${randomUUID()}`
    },
    body: JSON.stringify({ url: "http://merchant-receiver:4001/webhooks" })
  });
  assert.equal(epRes.status, 201, `register webhook endpoint expected 201 got ${epRes.status}`);
  assert.equal(epRes.json.hookmendSlug, `m-${merchantId}`);
  assert.equal(typeof epRes.json.outgoingSecret, "string", "expected one-time outgoingSecret on registration");
  const merchantASecret = epRes.json.outgoingSecret;
  await registerReceiverSecret(merchantId, merchantASecret);

  // Verify per-merchant secret isolation and no fallback to shared secret
  const merchantB = await createMerchant();
  const epBRes = await httpJson(`${PAYMENTS_URL}/v1/webhook-endpoints`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${merchantB.apiKey}`,
      "Idempotency-Key": `e2e-wh-b-${randomUUID()}`
    },
    body: JSON.stringify({ url: "http://merchant-receiver:4001/webhooks" })
  });
  assert.equal(epBRes.status, 201, `merchant B webhook endpoint expected 201 got ${epBRes.status}`);
  assert.equal(typeof epBRes.json.outgoingSecret, "string");
  await registerReceiverSecret(merchantB.merchantId, epBRes.json.outgoingSecret);

  const forgedPayload = JSON.stringify({ event: "payment.created", paymentId: randomUUID(), merchantId: merchantB.merchantId });
  const forgedTs = String(Date.now());
  const forgedEvId = randomUUID();
  const crossRes = await httpJson(`${RECEIVER_URL}/webhooks`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hookmend-timestamp": forgedTs,
      "x-hookmend-event-id": forgedEvId,
      "x-hookmend-event-type": "payment.created",
      "x-hookmend-signature": signWebhookForTest(merchantASecret, forgedTs, forgedEvId, forgedPayload)
    },
    body: forgedPayload
  });
  assert.equal(crossRes.status, 401, `merchant A secret must not verify for merchant B, got ${crossRes.status}`);

  const sharedRes = await httpJson(`${RECEIVER_URL}/webhooks`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hookmend-timestamp": forgedTs,
      "x-hookmend-event-id": randomUUID(),
      "x-hookmend-event-type": "payment.created",
      "x-hookmend-signature": signWebhookForTest(OUTGOING_SIGNING_SECRET, forgedTs, forgedEvId, forgedPayload)
    },
    body: forgedPayload
  });
  assert.equal(sharedRes.status, 401, `shared OUTGOING_SIGNING_SECRET must not verify, got ${sharedRes.status}`);
  console.log("PASS: registered per-merchant webhook secrets; cross-merchant and shared-secret forgery rejected");

  // 1. success -> authorized -> capture -> check 3 balances -> refund -> check 0/0/0
  const clearingBefore = (await findLedgerAccountByCode("RAYSPAY-CLEARING")).balancePaise;
  const feesBefore = (await findLedgerAccountByCode("RAYSPAY-FEES")).balancePaise;

  const pSuccess = await createPayment(apiKey, 10_000);
  await confirmPayment(apiKey, pSuccess, "success");
  await waitForStatus(apiKey, pSuccess, "authorized");

  const capRes = await httpJson(`${PAYMENTS_URL}/v1/payments/${pSuccess}/capture`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `e2e-cap-${randomUUID()}`
    }
  });
  assert.equal(capRes.status, 200, `capture expected 200 got ${capRes.status}`);
  assert.equal(capRes.json.feePaise, 200);
  assert.equal(capRes.json.netPaise, 9_800);

  const clearingAfterCap = (await findLedgerAccountByCode("RAYSPAY-CLEARING")).balancePaise;
  const feesAfterCap = (await findLedgerAccountByCode("RAYSPAY-FEES")).balancePaise;
  const merchantAcctAfterCap = await findLedgerAccountByCode(`RAYSPAY-MERCHANT-${merchantId}`);
  assert.equal(clearingAfterCap - clearingBefore, 10_000);
  assert.equal(merchantAcctAfterCap.balancePaise, 9_800);
  assert.equal(feesAfterCap - feesBefore, 200);

  const refRes = await httpJson(`${PAYMENTS_URL}/v1/payments/${pSuccess}/refunds`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `e2e-ref-${randomUUID()}`
    }
  });
  assert.equal(refRes.status, 201, `refund expected 201 got ${refRes.status}`);

  const clearingAfterRef = (await findLedgerAccountByCode("RAYSPAY-CLEARING")).balancePaise;
  const feesAfterRef = (await findLedgerAccountByCode("RAYSPAY-FEES")).balancePaise;
  const merchantAcctAfterRef = await findLedgerAccountByCode(`RAYSPAY-MERCHANT-${merchantId}`);
  assert.equal(clearingAfterRef, clearingBefore);
  assert.equal(merchantAcctAfterRef.balancePaise, 0);
  assert.equal(feesAfterRef, feesBefore);
  console.log("PASS: success -> authorized -> capture -> balances -> refund -> zero");

  // 2. insufficient_funds -> failed
  const pIns = await createPayment(apiKey, 5_000);
  await confirmPayment(apiKey, pIns, "insufficient_funds");
  await waitForStatus(apiKey, pIns, "failed");
  console.log("PASS: insufficient_funds -> failed");

  // 3. bank_timeout -> failed
  const pTimeout = await createPayment(apiKey, 5_000);
  await confirmPayment(apiKey, pTimeout, "bank_timeout");
  await waitForStatus(apiKey, pTimeout, "failed", 15_000);
  console.log("PASS: bank_timeout -> failed");

  // 4. late_callback -> authorized
  const pLate = await createPayment(apiKey, 5_000);
  await confirmPayment(apiKey, pLate, "late_callback");
  await waitForStatus(apiKey, pLate, "authorized", 15_000);
  console.log("PASS: late_callback -> authorized");

  // 5. duplicate_callback -> exactly one state change and one audit row to authorized
  const pDup = await createPayment(apiKey, 5_000);
  await confirmPayment(apiKey, pDup, "duplicate_callback");
  await waitForStatus(apiKey, pDup, "authorized");
  await new Promise((r) => setTimeout(r, 1_000));
  const dupTransitions = Number(
    psqlQuery(`SELECT COUNT(*) FROM payment_events WHERE payment_id = '${pDup}' AND to_status = 'authorized'`)
  );
  assert.equal(dupTransitions, 1, `duplicate_callback expected 1 authorized audit row, got ${dupTransitions}`);
  console.log("PASS: duplicate_callback -> 1 state change & 1 audit row");

  // 6. out_of_order -> ends authorized and later failed event is recorded as ignored
  const pOoo = await createPayment(apiKey, 5_000);
  await confirmPayment(apiKey, pOoo, "out_of_order");
  await waitForStatus(apiKey, pOoo, "authorized");
  await new Promise((r) => setTimeout(r, 1_000));
  const oooFinal = await httpJson(`${PAYMENTS_URL}/v1/payments/${pOoo}`, {
    headers: { Authorization: `Bearer ${apiKey}` }
  });
  assert.equal(oooFinal.json.status, "authorized");
  const ignoredCount = Number(
    psqlQuery(`SELECT COUNT(*) FROM processor_events WHERE payment_id = '${pOoo}' AND result = 'ignored'`)
  );
  assert.equal(ignoredCount, 1, `out_of_order expected 1 ignored processor event, got ${ignoredCount}`);
  console.log("PASS: out_of_order -> authorized, later failed event ignored");

  // 7. random scenario: fixed seed gives identical picks across simulator restarts + live flow works
  const seed = env.SIMULATOR_SEED || "rayspay-default-seed";
  const fixedIds = Array.from({ length: 20 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  const run1 = readRandomPicksInSimulator(seed, fixedIds);
  execFileSync("docker", [...composeBaseArgs(), "restart", "simulator"], {
    stdio: "inherit"
  });
  // Wait briefly for simulator health
  await new Promise((r) => setTimeout(r, 2_000));
  const run2 = readRandomPicksInSimulator(seed, fixedIds);
  assert.deepEqual(run1, run2, "seeded random outcomes must match across restarts");

  const pRnd = await createPayment(apiKey, 5_000);
  await confirmPayment(apiKey, pRnd, "random");
  const deadline = Date.now() + 15_000;
  let rndStatus = "created";
  while (Date.now() < deadline && rndStatus === "created") {
    const res = await httpJson(`${PAYMENTS_URL}/v1/payments/${pRnd}`, {
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    rndStatus = res.json.status;
    if (rndStatus === "created") await new Promise((r) => setTimeout(r, 150));
  }
  assert.ok(rndStatus === "authorized" || rndStatus === "failed", `unexpected random status: ${rndStatus}`);
  console.log(`PASS: random scenario deterministic across restarts; live payment -> ${rndStatus}`);

  // 8. Verify receiver got all 4 lifecycle webhooks for pSuccess, once per eventId, all validly signed
  async function waitForReceiverEvents(paymentId, expectedTypes, timeoutMs = 20_000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      try {
        const res = await httpJson(`${RECEIVER_URL}/events`);
        if (res.status === 200 && Array.isArray(res.json?.events)) {
          const matching = res.json.events.filter((e) => e.payload?.paymentId === paymentId);
          const types = new Set(matching.map((e) => e.eventType));
          if (expectedTypes.every((t) => types.has(t))) {
            return matching;
          }
        }
      } catch {
        // receiver may be restarting
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`Timed out waiting for receiver events ${expectedTypes.join(",")} for ${paymentId}`);
  }

  const successEvents = await waitForReceiverEvents(pSuccess, [
    "payment.created",
    "payment.authorized",
    "payment.captured",
    "payment.refunded"
  ]);
  const eventIds = successEvents.map((e) => e.eventId);
  assert.equal(new Set(eventIds).size, eventIds.length, "duplicate eventId received for pSuccess");
  assert.ok(successEvents.every((e) => e.signatureVerified === true), "unsigned or invalid webhook received");
  console.log("PASS: receiver got all 4 payment events once per eventId with valid signatures");

  // 9. Receiver down -> hookmend retries -> arrives once receiver is back
  execFileSync("docker", [...composeBaseArgs(), "stop", "merchant-receiver"], {
    stdio: "inherit"
  });
  const pRecvDown = await createPayment(apiKey, 2_500);
  await new Promise((r) => setTimeout(r, 2_000));
  execFileSync("docker", [...composeBaseArgs(), "start", "merchant-receiver"], {
    stdio: "inherit"
  });
  const retriedEvents = await waitForReceiverEvents(pRecvDown, ["payment.created"], 30_000);
  assert.ok(retriedEvents.every((e) => e.signatureVerified === true));
  console.log("PASS: receiver downtime retried by hookmend and delivered after recovery");

  // 10. hookmend down -> outbox keeps row PENDING -> delivers once hookmend returns
  //     (also verifies Hookmend restart preserves encrypted per-merchant secret delivery)
  execFileSync("docker", [...composeBaseArgs(), "stop", "hookmend"], {
    stdio: "inherit"
  });
  const pHmDown = await createPayment(apiKey, 3_500);
  await new Promise((r) => setTimeout(r, 1_500));
  const pendingStatus = psqlQuery(
    `SELECT status FROM outbox_events WHERE aggregate_id = '${pHmDown}' AND event_type = 'payment.created'`
  );
  assert.equal(pendingStatus, "PENDING", `expected outbox PENDING while hookmend stopped, got ${pendingStatus}`);
  execFileSync("docker", [...composeBaseArgs(), "start", "hookmend"], {
    stdio: "inherit"
  });
  const recoveredEvents = await waitForReceiverEvents(pHmDown, ["payment.created"], 45_000);
  assert.ok(recoveredEvents.every((e) => e.signatureVerified === true));
  const publishedStatus = psqlQuery(
    `SELECT status FROM outbox_events WHERE aggregate_id = '${pHmDown}' AND event_type = 'payment.created'`
  );
  assert.equal(publishedStatus, "PUBLISHED", `expected outbox PUBLISHED after hookmend recovery, got ${publishedStatus}`);
  console.log("PASS: hookmend downtime held outbox PENDING and delivered after recovery");

  // 10b. Rotate secret + restart merchant-receiver -> old secret rejected, new deliveries still verify
  const rotRes = await httpJson(`${PAYMENTS_URL}/v1/webhook-endpoints/${epRes.json.id}/rotate-secret`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` }
  });
  assert.equal(rotRes.status, 200, `rotate-secret expected 200 got ${rotRes.status}`);
  const rotatedSecret = rotRes.json.outgoingSecret;
  assert.equal(typeof rotatedSecret, "string");
  assert.notEqual(rotatedSecret, merchantASecret, "rotated secret must differ");
  await registerReceiverSecret(merchantId, rotatedSecret);

  execFileSync("docker", [...composeBaseArgs(), "restart", "merchant-receiver"], {
    stdio: "inherit"
  });
  await new Promise((r) => setTimeout(r, 2_000));

  const oldSigPayload = JSON.stringify({ event: "payment.created", paymentId: randomUUID(), merchantId });
  const oldSigTs = String(Date.now());
  const oldSigEvId = randomUUID();
  const oldRejected = await httpJson(`${RECEIVER_URL}/webhooks`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hookmend-timestamp": oldSigTs,
      "x-hookmend-event-id": oldSigEvId,
      "x-hookmend-event-type": "payment.created",
      "x-hookmend-signature": signWebhookForTest(merchantASecret, oldSigTs, oldSigEvId, oldSigPayload)
    },
    body: oldSigPayload
  });
  assert.equal(oldRejected.status, 401, `old rotated secret must be rejected after restart, got ${oldRejected.status}`);

  const pAfterRotate = await createPayment(apiKey, 1_500);
  const rotatedEvents = await waitForReceiverEvents(pAfterRotate, ["payment.created"], 30_000);
  assert.ok(rotatedEvents.every((e) => e.signatureVerified === true));
  const receiverDump = JSON.stringify((await httpJson(`${RECEIVER_URL}/events`)).json);
  assert.equal(receiverDump.includes(merchantASecret), false, "GET /events must not leak old secret");
  assert.equal(receiverDump.includes(rotatedSecret), false, "GET /events must not leak rotated secret");
  console.log("PASS: secret rotation + receiver restart verified; old secret rejected, GET /events clean");

  // 11. Dashboard health, auth cookie, CSRF/XFF protection, and live SSE payment_status + merchant-only balances
  const DASHBOARD_URL = `http://127.0.0.1:${env.DASHBOARD_PORT || 3001}`;
  const dashHealth = await httpJson(`${DASHBOARD_URL}/health`);
  assert.equal(dashHealth.status, 200, `dashboard /health expected 200 got ${dashHealth.status}`);

  // Unauthenticated /api/stream must return 401
  const unauthStream = await fetch(`${DASHBOARD_URL}/api/stream`);
  assert.equal(unauthStream.status, 401, `unauthenticated /api/stream expected 401 got ${unauthStream.status}`);

  // Cross-site POST rejected with 403
  const csrfBlocked = await httpJson(`${DASHBOARD_URL}/api/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://evil.example"
    },
    body: JSON.stringify({ email: "csrf@example.com", password: "wrong-password-123" })
  });
  assert.equal(csrfBlocked.status, 403, `cross-site POST expected 403 got ${csrfBlocked.status}`);

  // Signup a merchant via dashboard /api/auth/signup (HttpOnly; SameSite=Strict cookie; no token in JSON)
  const dashEmail = `e2e-${randomUUID()}@example.com`;
  const dashSignup = await httpJson(`${DASHBOARD_URL}/api/auth/signup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": "203.0.113.99"
    },
    body: JSON.stringify({
      businessName: "E2E Dashboard Merchant",
      email: dashEmail,
      password: "e2e-dashboard-password-123"
    })
  });
  assert.equal(dashSignup.status, 201, `dashboard signup expected 201 got ${dashSignup.status}`);
  assert.equal("sessionToken" in dashSignup.json, false, "sessionToken must never appear in browser JSON");
  const dashSetCookie = dashSignup.headers.get("set-cookie") ?? "";
  assert.ok(dashSetCookie.includes("HttpOnly"), "session cookie must be HttpOnly");
  assert.ok(dashSetCookie.includes("SameSite=Strict"), "session cookie must be SameSite=Strict");
  const dashCookie = dashSetCookie.split(";")[0];

  const sseController = new AbortController();
  const sseRes = await fetch(`${DASHBOARD_URL}/api/stream`, {
    headers: { Cookie: dashCookie },
    signal: sseController.signal
  });
  assert.equal(sseRes.status, 200, `dashboard /api/stream expected 200 got ${sseRes.status}`);

  const decoder = new TextDecoder();
  let sseText = "";
  let dashPaymentId = null;
  let sawPaymentStatus = false;
  const sseTimeout = setTimeout(() => sseController.abort(), 15_000);
  const consumePromise = (async () => {
    try {
      for await (const chunk of sseRes.body) {
        sseText += decoder.decode(chunk, { stream: true });
        if (dashPaymentId && sseText.includes("event: payment_status") && sseText.includes(dashPaymentId)) {
          sawPaymentStatus = true;
          sseController.abort();
        }
      }
    } catch {
      // expected on abort
    }
  })();

  const dashCreate = await httpJson(`${DASHBOARD_URL}/api/payments`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: dashCookie },
    body: JSON.stringify({ amountRupees: 42, scenario: "success" })
  });
  assert.equal(dashCreate.status, 201, `dashboard POST /api/payments expected 201 got ${dashCreate.status}`);
  dashPaymentId = dashCreate.json.id;

  if (sseText.includes("event: payment_status") && sseText.includes(dashPaymentId)) {
    sawPaymentStatus = true;
    sseController.abort();
  }
  await consumePromise;
  clearTimeout(sseTimeout);
  assert.ok(sawPaymentStatus, `dashboard SSE did not emit payment_status for ${dashPaymentId}`);
  assert.ok(sseText.includes("event: balances"), "dashboard SSE did not emit balances event");
  const balanceLine = sseText.split("\n").find((line, i, arr) => i > 0 && arr[i - 1].trim() === "event: balances");
  assert.ok(balanceLine && balanceLine.startsWith("data: "), "dashboard SSE balances event missing data line");
  const dashBal = JSON.parse(balanceLine.slice(6));
  assert.equal("clearingPaise" in dashBal, false, "dashboard SSE balances must not expose clearingPaise");
  assert.equal("feesPaise" in dashBal, false, "dashboard SSE balances must not expose feesPaise");
  assert.equal(dashBal.unavailable, false, "dashboard SSE balances should be available");
  assert.equal(typeof dashBal.merchantPaise, "number", "dashboard SSE balances missing merchantPaise");

  // Logout revokes session cookie
  const dashLogout = await httpJson(`${DASHBOARD_URL}/api/auth/logout`, {
    method: "POST",
    headers: { Cookie: dashCookie }
  });
  assert.equal(dashLogout.status, 200, `dashboard logout expected 200 got ${dashLogout.status}`);
  const afterLogout = await fetch(`${DASHBOARD_URL}/api/stream`, { headers: { Cookie: dashCookie } });
  assert.equal(afterLogout.status, 401, "revoked session cookie must be rejected with 401");
  console.log("PASS: dashboard auth (Strict HttpOnly cookie, CSRF block, signup, SSE, logout) verified");
}

main().catch((err) => {
  console.error("E2E_FAILED:", err?.message ?? err);
  process.exit(1);
});
