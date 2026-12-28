import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const envPath = path.join(rootDir, ".env");

const START_CMD = "docker compose --env-file .env -f infra/docker-compose.yml up -d --wait";
const GEN_SECRETS_MSG =
  "Run `bash scripts/gen-dev-secrets.sh` (Linux/macOS) or `powershell -ExecutionPolicy Bypass -File scripts/gen-dev-secrets.ps1` (Windows).";

const ALLOWED_SCENARIOS = [
  "success",
  "insufficient_funds",
  "bank_timeout",
  "late_callback",
  "duplicate_callback",
  "out_of_order",
  "random"
];

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

function formatRs(paise) {
  const sign = paise < 0 ? "-" : "";
  return `${sign}Rs ${(Math.abs(paise) / 100).toFixed(2)}`;
}

function loadDotEnv() {
  if (!fs.existsSync(envPath)) {
    fail(`.env file not found. ${GEN_SECRETS_MSG}`);
  }
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

function checkDockerRunning() {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 10_000 });
  } catch {
    fail(`Docker is not running. Start Docker Desktop, then run: ${START_CMD}`);
  }
}

async function checkHealth(url, name) {
  try {
    const res = await fetch(`${url}/actuator/health`, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) {
      fail(`${name} is not healthy yet (HTTP ${res.status}). Start it with: ${START_CMD}`);
    }
  } catch {
    fail(`${name} is not running. Start it with: ${START_CMD}`);
  }
}

function mintLedgerJwt(secret, issuer) {
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: "HS256", typ: "JWT" });
  const payload = encode({
    sub: "rayspay-payments",
    roles: ["OPS_MAKER"],
    iss: issuer,
    iat: now,
    exp: now + 60
  });
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

async function requestJson(url, options = {}) {
  let res;
  try {
    res = await fetch(url, { ...options, signal: AbortSignal.timeout(15_000) });
  } catch (err) {
    fail(`Request to ${url} failed (${err?.name ?? "network error"}). Start it with: ${START_CMD}`);
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function findLedgerAccount(ledgerUrl, token, code) {
  for (let page = 0; page < 20; page++) {
    const { status, json } = await requestJson(`${ledgerUrl}/api/v1/accounts?page=${page}&size=100`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (status !== 200 || !json) {
      fail(`Could not read LedgerGuard account ${code} (HTTP ${status}).`);
    }
    for (const acct of json.content ?? []) {
      if (acct.code === code) return acct;
    }
    if (json.last) return null;
  }
  return null;
}

async function readThreeBalances(ledgerUrl, secret, issuer, merchantId) {
  const token = mintLedgerJwt(secret, issuer);
  const clearing = await findLedgerAccount(ledgerUrl, token, "RAYSPAY-CLEARING");
  const merchant = await findLedgerAccount(ledgerUrl, token, `RAYSPAY-MERCHANT-${merchantId}`);
  const fees = await findLedgerAccount(ledgerUrl, token, "RAYSPAY-FEES");
  if (!clearing || !merchant || !fees) {
    fail("Expected LedgerGuard accounts were not found.");
  }
  return {
    clearing: clearing.balancePaise,
    merchant: merchant.balancePaise,
    fees: fees.balancePaise
  };
}

export function makeDemoMerchantReference() {
  const id = randomUUID().replace(/-/g, "").slice(0, 12);
  return `demo-r${id.slice(0, 4)}x${id.slice(4, 8)}z${id.slice(8, 12)}`;
}

async function main() {
  const scenario = (process.argv[2] ?? "success").trim();
  if (!ALLOWED_SCENARIOS.includes(scenario)) {
    fail(`Unknown scenario "${scenario}". Choose one of: ${ALLOWED_SCENARIOS.join(", ")}`);
  }

  loadDotEnv();

  const paymentsPort = process.env.PAYMENTS_PORT || "8080";
  const ledgerPort = process.env.LEDGER_PORT || "8081";
  const receiverPort = process.env.MERCHANT_RECEIVER_PORT || "4001";
  const paymentsUrl = `http://127.0.0.1:${paymentsPort}`;
  const ledgerUrl = `http://127.0.0.1:${ledgerPort}`;
  const receiverUrl = `http://127.0.0.1:${receiverPort}`;
  const adminToken = process.env.PAYMENTS_ADMIN_TOKEN || "";
  const receiverAdminToken = process.env.RECEIVER_ADMIN_TOKEN || "";
  const jwtSecret = process.env.JWT_SECRET || "";
  const jwtIssuer = process.env.LEDGERGUARD_SECURITY_JWT_ISSUER || "ledgerguard";

  if (!adminToken || adminToken.length < 24) {
    fail(`PAYMENTS_ADMIN_TOKEN is missing or too short in .env. ${GEN_SECRETS_MSG}`);
  }
  if (!receiverAdminToken || receiverAdminToken.length < 24) {
    fail(`RECEIVER_ADMIN_TOKEN is missing or too short in .env. ${GEN_SECRETS_MSG}`);
  }
  if (Buffer.byteLength(jwtSecret, "utf8") < 32) {
    fail(`JWT_SECRET is missing or too short in .env. ${GEN_SECRETS_MSG}`);
  }

  checkDockerRunning();
  await checkHealth(paymentsUrl, "Payments service");
  await checkHealth(ledgerUrl, "LedgerGuard");

  console.log(`Rayspay demo (TEST MODE ONLY, fake money) — scenario: ${scenario}`);

  // 1. Bootstrap a test merchant (never print full key or admin token)
  const merchantRes = await requestJson(`${paymentsUrl}/internal/merchants`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Token": adminToken
    },
    body: JSON.stringify({ name: `Demo Merchant ${randomUUID().slice(0, 8)}` })
  });
  if (merchantRes.status !== 201 || !merchantRes.json?.merchantId || !merchantRes.json?.apiKey) {
    fail(`Could not create test merchant (HTTP ${merchantRes.status}).`);
  }
  const merchantId = merchantRes.json.merchantId;
  const apiKey = merchantRes.json.apiKey;
  const displayPrefix = String(merchantRes.json.keyPrefix ?? "rk_test_").slice(0, 12);
  console.log(`1. Created test merchant ${merchantId} (key prefix: ${displayPrefix}...)`);

  // 1b. Register the local demo merchant-receiver as this merchant's webhook endpoint
  const epRes = await requestJson(`${paymentsUrl}/v1/webhook-endpoints`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `demo-wh-${randomUUID()}`
    },
    body: JSON.stringify({ url: "http://merchant-receiver:4001/webhooks" })
  });
  if (epRes.status !== 201) {
    fail(`Could not register webhook endpoint (HTTP ${epRes.status}).`);
  }
  const outgoingSecret = epRes.json?.outgoingSecret;
  if (typeof outgoingSecret !== "string" || outgoingSecret.length < 24) {
    fail("Payments service did not return a per-merchant outgoingSecret (ensure Hookmend has OUTGOING_SECRETS_KEY set and Rays is v0.4.0+).");
  }
  const recvSecRes = await requestJson(`${receiverUrl}/internal/merchants/${merchantId}/webhook-secret`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Receiver-Admin-Token": receiverAdminToken
    },
    body: JSON.stringify({ secret: outgoingSecret })
  });
  if (recvSecRes.status !== 200) {
    fail(`Could not register webhook secret with merchant-receiver (HTTP ${recvSecRes.status}).`);
  }
  console.log(`   Registered demo webhook endpoint (hookmend source: ${epRes.json.hookmendSlug})`);

  // 2. Create a payment for Rs 100.00 (10000 paise)
  const amountPaise = 10_000;
  const createRes = await requestJson(`${paymentsUrl}/v1/payments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `demo-create-${randomUUID()}`
    },
    body: JSON.stringify({
      amountPaise,
      currency: "INR",
      merchantReference: makeDemoMerchantReference()
    })
  });
  if (createRes.status !== 201 || !createRes.json?.id) {
    fail(`Could not create payment (HTTP ${createRes.status}).`);
  }
  const paymentId = createRes.json.id;
  console.log(`2. Created payment ${paymentId} for ${formatRs(amountPaise)} (status: ${createRes.json.status})`);

  // 3. Confirm payment with the requested simulator scenario
  const confirmRes = await requestJson(`${paymentsUrl}/v1/payments/${paymentId}/confirm`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `demo-confirm-${randomUUID()}`
    },
    body: JSON.stringify({ testScenario: scenario })
  });
  if (confirmRes.status !== 202) {
    fail(`Could not confirm payment (HTTP ${confirmRes.status}).`);
  }
  console.log(`3. Requested authorization from simulator (scenario: ${scenario})`);

  // 4. Poll until authorized or failed
  const pollTimeoutMs = scenario === "bank_timeout" || scenario === "random" ? 45_000 : 20_000;
  const deadline = Date.now() + pollTimeoutMs;
  let currentStatus = "created";
  while (Date.now() < deadline) {
    const getRes = await requestJson(`${paymentsUrl}/v1/payments/${paymentId}`, {
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    if (getRes.status !== 200 || !getRes.json?.status) {
      fail(`Could not check payment status (HTTP ${getRes.status}).`);
    }
    currentStatus = getRes.json.status;
    if (currentStatus === "authorized" || currentStatus === "failed") {
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (currentStatus === "created") {
    fail(`Timed out after ${Math.round(pollTimeoutMs / 1000)}s waiting for simulator callback (payment stayed in "created").`);
  }
  console.log(`4. Simulator callback arrived — payment is now "${currentStatus}"`);

  if (currentStatus === "failed") {
    console.log("Demo finished: payment failed as simulated (no money moved, nothing captured or refunded).");
    return;
  }

  // Record global ledger baseline before capture so balances stay clear on repeated runs
  const tokenBefore = mintLedgerJwt(jwtSecret, jwtIssuer);
  const clearingBeforeAcct = await findLedgerAccount(ledgerUrl, tokenBefore, "RAYSPAY-CLEARING");
  const feesBeforeAcct = await findLedgerAccount(ledgerUrl, tokenBefore, "RAYSPAY-FEES");
  const clearingBefore = clearingBeforeAcct ? clearingBeforeAcct.balancePaise : 0;
  const feesBefore = feesBeforeAcct ? feesBeforeAcct.balancePaise : 0;

  // 5. Capture payment
  const captureRes = await requestJson(`${paymentsUrl}/v1/payments/${paymentId}/capture`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `demo-capture-${randomUUID()}`
    }
  });
  if (captureRes.status !== 200 || !captureRes.json) {
    fail(`Could not capture payment (HTTP ${captureRes.status}).`);
  }
  console.log(
    `5. Captured ${formatRs(captureRes.json.amountPaise)} (fee: ${formatRs(captureRes.json.feePaise)}, net to merchant: ${formatRs(captureRes.json.netPaise)})`
  );

  // 6. Read LedgerGuard balances after capture
  const afterCapture = await readThreeBalances(ledgerUrl, jwtSecret, jwtIssuer, merchantId);
  console.log(
    `6. Ledger after capture: clearing ${formatRs(afterCapture.clearing - clearingBefore)}, merchant ${formatRs(afterCapture.merchant)}, platform fees ${formatRs(afterCapture.fees - feesBefore)}`
  );

  // 7. Refund payment
  const refundRes = await requestJson(`${paymentsUrl}/v1/payments/${paymentId}/refunds`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `demo-refund-${randomUUID()}`
    }
  });
  if (refundRes.status !== 201 || !refundRes.json) {
    fail(`Could not refund payment (HTTP ${refundRes.status}).`);
  }
  console.log(`7. Refunded ${formatRs(refundRes.json.amountPaise)} (status: ${refundRes.json.status})`);

  // 8. Read LedgerGuard balances after refund
  const afterRefund = await readThreeBalances(ledgerUrl, jwtSecret, jwtIssuer, merchantId);
  console.log(
    `8. Ledger after refund: clearing ${formatRs(afterRefund.clearing - clearingBefore)}, merchant ${formatRs(afterRefund.merchant)}, platform fees ${formatRs(afterRefund.fees - feesBefore)}`
  );

  // 9. Poll the demo merchant-receiver for delivered webhooks
  const expectedTypes = ["payment.created", "payment.authorized", "payment.captured", "payment.refunded"];
  const whDeadline = Date.now() + 15_000;
  let received = [];
  while (Date.now() < whDeadline) {
    const whRes = await requestJson(`${receiverUrl}/events`);
    if (whRes.status === 200 && Array.isArray(whRes.json?.events)) {
      received = whRes.json.events.filter((e) => e.payload?.paymentId === paymentId);
      const seenTypes = new Set(received.map((e) => e.eventType));
      if (expectedTypes.every((t) => seenTypes.has(t))) {
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const allVerified = received.length > 0 && received.every((e) => e.signatureVerified === true);
  console.log(
    `9. Webhooks delivered to merchant-receiver: ${received.map((e) => e.eventType).join(", ")} (signatures verified: ${allVerified ? "YES" : "NO"})`
  );
  if (!expectedTypes.every((t) => received.some((e) => e.eventType === t)) || !allVerified) {
    fail("Not all expected signed webhooks arrived at merchant-receiver in time.");
  }
  console.log("Demo complete!");
}

const isEntryPoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntryPoint) {
  main().catch((err) => {
    fail(err?.message ?? "Unexpected error");
  });
}
