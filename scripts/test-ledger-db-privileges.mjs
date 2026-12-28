import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = new Set(process.argv.slice(2));
const LEDGER_ONLY = args.has("--ledger-only");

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

const envPath = resolve(process.env.RAYSPAY_ENV_FILE || ".env");
const env = loadEnv(envPath);
const COMPOSE_FILE = process.env.RAYSPAY_COMPOSE_FILE || "infra/docker-compose.yml";
const COMPOSE_PROJECT = process.env.COMPOSE_PROJECT_NAME || "";

const LEDGER_URL = process.env.TEST_LEDGER_URL || `http://127.0.0.1:${env.LEDGER_PORT || 8081}`;
const PAYMENTS_URL = process.env.TEST_PAYMENTS_URL || `http://127.0.0.1:${env.PAYMENTS_PORT || 8080}`;
const ADMIN_TOKEN = env.PAYMENTS_ADMIN_TOKEN;
const LEDGER_JWT_SECRET = env.JWT_SECRET;
const LEDGER_JWT_ISSUER = env.LEDGERGUARD_SECURITY_JWT_ISSUER || "ledgerguard";

const LEDGER_DB = env.POSTGRES_DB;
const LEDGER_DB_HOST = env.LEDGER_DB_HOST || "postgres";
const LEDGER_DB_PORT = env.LEDGER_DB_PORT || "5432";
const LEDGER_DB_SSLMODE = env.LEDGER_DB_SSLMODE || "";
const EXTERNAL_CA_CERT_FILE = process.env.EXTERNAL_CA_CERT_FILE || env.EXTERNAL_CA_CERT_FILE || "";
const EXTERNAL_DB_NETWORK = process.env.EXTERNAL_DB_NETWORK || env.EXTERNAL_DB_NETWORK || "";
const PSQL_CLIENT_IMAGE = process.env.RAYSPAY_PSQL_CLIENT_IMAGE || "rayspay-psql-client:pg16";
const USE_EXTERNAL_PG = LEDGER_DB_HOST !== "postgres" || process.env.RAYSPAY_EXTERNAL_DB === "true";
const MIGRATOR_USER = env.LEDGER_MIGRATOR_USER || "ledgerguard_migrator";
const MIGRATOR_PASSWORD = env.LEDGER_MIGRATOR_PASSWORD;
const APP_USER = env.LEDGER_APP_USER || "ledgerguard_app";
const APP_PASSWORD = env.LEDGER_APP_PASSWORD;

assert.ok(LEDGER_DB, "POSTGRES_DB must be set");
assert.ok(MIGRATOR_PASSWORD, "LEDGER_MIGRATOR_PASSWORD must be set");
assert.ok(APP_PASSWORD, "LEDGER_APP_PASSWORD must be set");
assert.ok(LEDGER_JWT_SECRET, "JWT_SECRET must be set");

function composeArgs() {
  const base = ["compose", "--env-file", envPath];
  if (COMPOSE_PROJECT) base.push("-p", COMPOSE_PROJECT);
  base.push("-f", COMPOSE_FILE);
  return base;
}

function psqlExec({ user, password, sql, allowFailure = false }) {
  const cmdArgs = USE_EXTERNAL_PG
    ? [
        "run",
        "--rm",
        ...(EXTERNAL_DB_NETWORK ? ["--network", EXTERNAL_DB_NETWORK] : []),
        "-e",
        "PGPASSWORD",
        ...(LEDGER_DB_SSLMODE ? ["-e", `PGSSLMODE=${LEDGER_DB_SSLMODE}`] : []),
        ...(EXTERNAL_CA_CERT_FILE
          ? ["-v", `${EXTERNAL_CA_CERT_FILE}:/etc/ssl/rayspay/ca.crt:ro`, "-e", "PGSSLROOTCERT=/etc/ssl/rayspay/ca.crt"]
          : LEDGER_DB_SSLMODE === "verify-full" || LEDGER_DB_SSLMODE === "verify-ca"
            ? ["-e", "PGSSLROOTCERT=system"]
            : []),
        PSQL_CLIENT_IMAGE,
        "psql",
        "-v",
        "ON_ERROR_STOP=1",
        "-h",
        LEDGER_DB_HOST,
        "-p",
        LEDGER_DB_PORT,
        "-U",
        user,
        "-d",
        LEDGER_DB,
        "-t",
        "-A",
        "-c",
        sql
      ]
    : [
        ...composeArgs(),
        "exec",
        "-T",
        "-e",
        "PGPASSWORD",
        "postgres",
        "psql",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        user,
        "-d",
        LEDGER_DB,
        "-t",
        "-A",
        "-c",
        sql
      ];
  try {
    const out = execFileSync("docker", cmdArgs, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PGPASSWORD: password }
    }).trim();
    return { ok: true, out, err: "" };
  } catch (e) {
    const err = String(e.stderr || e.message || "");
    if (!allowFailure) {
      throw new Error(`psql failed unexpectedly for role ${user}: ${err.trim()}`);
    }
    return { ok: false, out: String(e.stdout || "").trim(), err };
  }
}

function mintLedgerJwt(sub, roles) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const header = b64({ alg: "HS256", typ: "JWT" });
  const payload = b64({ sub, roles, iss: LEDGER_JWT_ISSUER, iat: now, exp: now + 120 });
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
  return { status: res.status, json };
}

function assertForbiddenAsApp(label, sql) {
  const res = psqlExec({ user: APP_USER, password: APP_PASSWORD, sql, allowFailure: true });
  assert.equal(res.ok, false, `Expected forbidden operation to fail as ${APP_USER}: ${label}`);
  assert.match(
    res.err,
    /permission denied|must be owner/i,
    `Expected permission/ownership error for ${label}, got: ${res.err.trim()}`
  );
  console.log(`PASS (blocked): ${label}`);
}

async function ensureAccount(token, code, name, accountType, allowOverdraft = false) {
  for (let page = 0; page < 20; page++) {
    const { status, json } = await httpJson(`${LEDGER_URL}/api/v1/accounts?page=${page}&size=100`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(status, 200, `GET /api/v1/accounts failed with ${status}`);
    const existing = (json.content || []).find((a) => a.code === code);
    if (existing) return existing;
    if (json.last) break;
  }
  const createRes = await httpJson(`${LEDGER_URL}/api/v1/accounts`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ code, name, accountType, currency: "INR", allowOverdraft })
  });
  assert.equal(createRes.status, 201, `POST /api/v1/accounts (${code}) expected 201 got ${createRes.status}: ${JSON.stringify(createRes.json)}`);
  return createRes.json;
}

async function verifyRolesAndOwnership() {
  const flags = psqlExec({
    user: APP_USER,
    password: APP_PASSWORD,
    sql: `SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit FROM pg_roles WHERE rolname = current_user`
  }).out;
  assert.equal(flags, "f|f|f|f|f", `Expected ${APP_USER} flags f|f|f|f|f, got ${flags}`);

  const migFlags = psqlExec({
    user: MIGRATOR_USER,
    password: MIGRATOR_PASSWORD,
    sql: `SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit FROM pg_roles WHERE rolname = current_user`
  }).out;
  assert.equal(migFlags, "f|f|f|f|f", `Expected ${MIGRATOR_USER} flags f|f|f|f|f, got ${migFlags}`);

  const appOwnedTables = Number(
    psqlExec({
      user: APP_USER,
      password: APP_PASSWORD,
      sql: `SELECT COUNT(*) FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user`
    }).out
  );
  assert.equal(appOwnedTables, 0, `Expected ${APP_USER} to own 0 tables, got ${appOwnedTables}`);

  const nonMigratorOwnedTables = Number(
    psqlExec({
      user: MIGRATOR_USER,
      password: MIGRATOR_PASSWORD,
      sql: `SELECT COUNT(*) FROM pg_tables WHERE schemaname = 'public' AND tableowner <> '${MIGRATOR_USER}'`
    }).out
  );
  assert.equal(nonMigratorOwnedTables, 0, `Expected all public tables to be owned by ${MIGRATOR_USER}`);

  const tableCount = Number(
    psqlExec({
      user: MIGRATOR_USER,
      password: MIGRATOR_PASSWORD,
      sql: `SELECT COUNT(*) FROM pg_tables WHERE schemaname = 'public'`
    }).out
  );
  assert.equal(tableCount, 15, `Expected 14 LedgerGuard tables + flyway_schema_history = 15, got ${tableCount}`);
  console.log(`PASS: role flags non-elevated and ownership verified (${tableCount} tables owned by ${MIGRATOR_USER}, 0 by ${APP_USER})`);
}

function verifyForbiddenOps() {
  assertForbiddenAsApp("CREATE TABLE in public", "CREATE TABLE public._priv_probe (id int)");
  assertForbiddenAsApp("ALTER TABLE DISABLE TRIGGER", "ALTER TABLE public.journal_postings DISABLE TRIGGER ALL");
  assertForbiddenAsApp("DROP TRIGGER on journal_postings", "DROP TRIGGER trg_prevent_journal_postings_mutation ON public.journal_postings");
  assertForbiddenAsApp("DROP TRIGGER on journal_entries", "DROP TRIGGER trg_prevent_journal_entries_mutation ON public.journal_entries");
  assertForbiddenAsApp("UPDATE journal_postings", "UPDATE public.journal_postings SET amount_paise = amount_paise WHERE false");
  assertForbiddenAsApp("DELETE journal_postings", "DELETE FROM public.journal_postings WHERE false");
  assertForbiddenAsApp("TRUNCATE journal_postings", "TRUNCATE public.journal_postings");
  assertForbiddenAsApp("UPDATE audit_chain_events", "UPDATE public.audit_chain_events SET event_type = event_type WHERE false");
  assertForbiddenAsApp("DELETE audit_chain_events", "DELETE FROM public.audit_chain_events WHERE false");
  assertForbiddenAsApp("DELETE break_triage_proposals", "DELETE FROM public.break_triage_proposals WHERE false");
  assertForbiddenAsApp("UPDATE processed_inbox_events", "UPDATE public.processed_inbox_events SET event_type = event_type WHERE false");
  assertForbiddenAsApp("DELETE processed_inbox_events", "DELETE FROM public.processed_inbox_events WHERE false");
  assertForbiddenAsApp("DELETE accounts", "DELETE FROM public.accounts WHERE false");
  assertForbiddenAsApp("DELETE journal_entries", "DELETE FROM public.journal_entries WHERE false");
  assertForbiddenAsApp("DELETE journal_reversal_requests", "DELETE FROM public.journal_reversal_requests WHERE false");
  assertForbiddenAsApp("DELETE idempotency_keys", "DELETE FROM public.idempotency_keys WHERE false");
  assertForbiddenAsApp("DELETE outbox_events", "DELETE FROM public.outbox_events WHERE false");
  assertForbiddenAsApp("DELETE settlement_batches", "DELETE FROM public.settlement_batches WHERE false");
  assertForbiddenAsApp("DELETE settlement_items", "DELETE FROM public.settlement_items WHERE false");
  assertForbiddenAsApp("DELETE reconciliation_breaks", "DELETE FROM public.reconciliation_breaks WHERE false");
  assertForbiddenAsApp("DELETE adjustment_approvals", "DELETE FROM public.adjustment_approvals WHERE false");
  assertForbiddenAsApp(
    "INSERT flyway_schema_history",
    "INSERT INTO public.flyway_schema_history (installed_rank, description, type, script, installed_by, execution_time, success) VALUES (999999, 'probe', 'SQL', 'probe', 'probe', 0, true)"
  );
  assertForbiddenAsApp("UPDATE flyway_schema_history", "UPDATE public.flyway_schema_history SET success = success WHERE false");
  assertForbiddenAsApp("DELETE flyway_schema_history", "DELETE FROM public.flyway_schema_history WHERE false");
}

async function verifyReversalDeletesPrecedent() {
  const adminToken = mintLedgerJwt("priv-test-admin", ["ADMIN", "OPS_MAKER", "OPS_CHECKER"]);
  const ingestionToken = mintLedgerJwt("priv-test-ingestion", ["INGESTION"]);
  const makerToken = mintLedgerJwt("priv-test-maker", ["OPS_MAKER"]);
  const checkerToken = mintLedgerJwt("priv-test-checker", ["OPS_CHECKER"]);
  const checker2Token = mintLedgerJwt("priv-test-checker-2", ["OPS_CHECKER"]);

  const clearing = await ensureAccount(adminToken, "DEMO_SETTLEMENT_CLEARING", "Demo Settlement Clearing", "ASSET", true);
  await ensureAccount(adminToken, "DEMO_GATEWAY_FEE_EXPENSE", "Demo Gateway Fee Expense", "EXPENSE", false);
  await ensureAccount(adminToken, "SUSPENSE-CLEARING", "Suspense Clearing", "LIABILITY", false);
  const merchAcct = await ensureAccount(adminToken, `PRIV-MERCH-${randomUUID().slice(0, 8)}`, "Privilege Test Merchant", "LIABILITY", false);

  // 1. Capture a payment journal and reverse it via two-step reversal
  const payRef = `PAY-PRIV-${randomUUID().slice(0, 8)}`;
  const payRes = await httpJson(`${LEDGER_URL}/api/v1/payments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ingestionToken}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `priv-pay-${randomUUID()}`
    },
    body: JSON.stringify({
      referenceId: payRef,
      description: "Privilege test capture",
      clearingAccountId: clearing.id,
      sourceAccountId: merchAcct.id,
      amountPaise: 10_000
    })
  });
  assert.equal(payRes.status, 201, `capture via LedgerGuard expected 201 got ${payRes.status}: ${JSON.stringify(payRes.json)}`);
  const capturedJournalId = payRes.json.journalEntryId;

  const revReq = await httpJson(`${LEDGER_URL}/api/v1/journals/${capturedJournalId}/reversal-requests`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${makerToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ reason: "Privilege test payment reversal" })
  });
  assert.equal(revReq.status, 201, `reversal-request expected 201 got ${revReq.status}: ${JSON.stringify(revReq.json)}`);

  const revApprove = await httpJson(`${LEDGER_URL}/api/v1/reversal-requests/${revReq.json.id}/approve`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${checkerToken}`,
      "Idempotency-Key": `priv-rev-app-${randomUUID()}`
    }
  });
  assert.equal(revApprove.status, 201, `approve reversal expected 201 got ${revApprove.status}: ${JSON.stringify(revApprove.json)}`);
  console.log("PASS (LedgerGuard API): payment capture and two-step reversal succeeded under limited DB user");

  // 2. Reconciliation break -> triage -> four-eyes approve (inserts resolved_break_memories) ->
  //    reverse adjustment journal (triggers ApprovalService.onJournalReversed -> DELETE resolved_break_memories)
  const batchRef = `BATCH-PRIV-${randomUUID().slice(0, 8)}`;
  const extRef = `EXT-PRIV-${randomUUID().slice(0, 8)}`;
  const batchRes = await httpJson(`${LEDGER_URL}/api/v1/reconciliation/batches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${makerToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      batchReference: batchRef,
      sourceProvider: "RAZORPAY",
      items: [
        {
          externalReference: extRef,
          settledAmountPaise: 5_000,
          reportedFeePaise: 100,
          currency: "INR",
          settledAt: new Date().toISOString(),
          rawNarration: `Privilege test settlement ${extRef}`
        }
      ]
    })
  });
  assert.equal(batchRes.status, 201, `ingest batch expected 201 got ${batchRes.status}: ${JSON.stringify(batchRes.json)}`);

  const batchId = batchRes.json.id;
  assert.ok(batchId, `expected batch id in ${JSON.stringify(batchRes.json)}`);
  const breaksRes = await httpJson(`${LEDGER_URL}/api/v1/reconciliation/breaks?batchId=${batchId}&size=10`, {
    headers: { Authorization: `Bearer ${makerToken}` }
  });
  assert.equal(breaksRes.status, 200, `list breaks expected 200 got ${breaksRes.status}: ${JSON.stringify(breaksRes.json)}`);
  assert.ok(breaksRes.json.content.length >= 1, "expected at least 1 reconciliation break");
  const breakId = breaksRes.json.content[0].id;

  const triageRes = await httpJson(`${LEDGER_URL}/api/v1/triage/breaks/${breakId}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${makerToken}` }
  });
  assert.equal(triageRes.status, 201, `triage expected 201 got ${triageRes.status}: ${JSON.stringify(triageRes.json)}`);
  const proposalId = triageRes.json.id;

  const submitRes = await httpJson(`${LEDGER_URL}/api/v1/approvals`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${makerToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      proposalId,
      makerComment: "Privilege test submit"
    })
  });
  assert.equal(submitRes.status, 201, `submit approval expected 201 got ${submitRes.status}: ${JSON.stringify(submitRes.json)}`);
  const approvalId = submitRes.json.id;

  const decideRes = await httpJson(`${LEDGER_URL}/api/v1/approvals/${approvalId}/decision`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${checkerToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      decision: "APPROVE",
      checkerComment: "Privilege test approve"
    })
  });
  assert.equal(decideRes.status, 200, `approve decision expected 200 got ${decideRes.status}: ${JSON.stringify(decideRes.json)}`);
  assert.equal(decideRes.json.status, "APPROVED_AND_POSTED");
  const adjJournalId = decideRes.json.postedJournalEntryId;
  assert.ok(adjJournalId, "expected postedJournalEntryId after adjustment approval");

  const memCountBefore = Number(
    psqlExec({
      user: APP_USER,
      password: APP_PASSWORD,
      sql: `SELECT COUNT(*) FROM public.resolved_break_memories WHERE break_id = '${breakId}'`
    }).out
  );
  assert.equal(memCountBefore, 1, `expected 1 resolved_break_memories row after approval, got ${memCountBefore}`);

  // Prove UPSERT privilege directly as app user on that same row (updates rationale in place)
  const upsertRes = psqlExec({
    user: APP_USER,
    password: APP_PASSWORD,
    sql: `UPDATE public.resolved_break_memories SET rationale = rationale WHERE break_id = '${breakId}'`
  });
  assert.equal(upsertRes.ok, true);
  console.log("PASS: resolved_break_memories INSERT and UPDATE succeeded under limited DB user");

  // Trigger ApprovalService.onJournalReversed() -> DELETE FROM resolved_break_memories
  const adjRevReq = await httpJson(`${LEDGER_URL}/api/v1/journals/${adjJournalId}/reversal-requests`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${makerToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ reason: "Test precedent deletion under limited DB user" })
  });
  assert.equal(adjRevReq.status, 201, `adj reversal request expected 201 got ${adjRevReq.status}`);

  const adjRevApprove = await httpJson(`${LEDGER_URL}/api/v1/reversal-requests/${adjRevReq.json.id}/approve`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${checker2Token}`,
      "Idempotency-Key": `priv-adj-rev-${randomUUID()}`
    }
  });
  assert.equal(adjRevApprove.status, 201, `adj reversal approve expected 201 got ${adjRevApprove.status}: ${JSON.stringify(adjRevApprove.json)}`);

  const memCountAfter = Number(
    psqlExec({
      user: APP_USER,
      password: APP_PASSWORD,
      sql: `SELECT COUNT(*) FROM public.resolved_break_memories WHERE break_id = '${breakId}'`
    }).out
  );
  assert.equal(memCountAfter, 0, `expected resolved_break_memories row to be deleted on reversal, got ${memCountAfter}`);

  const approvalStatusAfter = psqlExec({
    user: APP_USER,
    password: APP_PASSWORD,
    sql: `SELECT status FROM public.adjustment_approvals WHERE id = '${approvalId}'`
  }).out;
  assert.equal(approvalStatusAfter, "SUPERSEDED", `expected approval SUPERSEDED, got ${approvalStatusAfter}`);

  const breakStatusAfter = psqlExec({
    user: APP_USER,
    password: APP_PASSWORD,
    sql: `SELECT status FROM public.reconciliation_breaks WHERE id = '${breakId}'`
  }).out;
  assert.equal(breakStatusAfter, "OPEN", `expected break reopened to OPEN, got ${breakStatusAfter}`);
  console.log("PASS: reversal deleted resolved_break_memories precedent, marked approval SUPERSEDED, and reopened break");
}

async function verifyRaysCaptureAndRefund() {
  if (LEDGER_ONLY) {
    console.log("SKIP: Rays capture/refund check (--ledger-only)");
    return;
  }
  const mRes = await httpJson(`${PAYMENTS_URL}/internal/merchants`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Token": ADMIN_TOKEN
    },
    body: JSON.stringify({ name: `DB Priv Merchant ${randomUUID()}` })
  });
  assert.equal(mRes.status, 201, `create merchant expected 201 got ${mRes.status}`);
  const { apiKey } = mRes.json;

  const pRes = await httpJson(`${PAYMENTS_URL}/v1/payments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `priv-rp-create-${randomUUID()}`
    },
    body: JSON.stringify({ amountPaise: 10_000, currency: "INR" })
  });
  assert.equal(pRes.status, 201);
  const paymentId = pRes.json.id;

  const cRes = await httpJson(`${PAYMENTS_URL}/v1/payments/${paymentId}/confirm`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `priv-rp-conf-${randomUUID()}`
    },
    body: JSON.stringify({ testScenario: "success" })
  });
  assert.equal(cRes.status, 202);

  const deadline = Date.now() + 15_000;
  let status = "created";
  while (Date.now() < deadline && status !== "authorized") {
    const r = await httpJson(`${PAYMENTS_URL}/v1/payments/${paymentId}`, {
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    status = r.json.status;
    if (status !== "authorized") await new Promise((r2) => setTimeout(r2, 150));
  }
  assert.equal(status, "authorized");

  const capRes = await httpJson(`${PAYMENTS_URL}/v1/payments/${paymentId}/capture`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `priv-rp-cap-${randomUUID()}`
    }
  });
  assert.equal(capRes.status, 200);

  const refRes = await httpJson(`${PAYMENTS_URL}/v1/payments/${paymentId}/refunds`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": `priv-rp-ref-${randomUUID()}`
    }
  });
  assert.equal(refRes.status, 201);
  console.log("PASS (Rays API): payment capture and refund succeeded with limited LedgerGuard DB user");
}

async function main() {
  await verifyRolesAndOwnership();
  verifyForbiddenOps();
  await verifyReversalDeletesPrecedent();
  await verifyRaysCaptureAndRefund();
  console.log("ALL_LEDGER_DB_PRIVILEGE_CHECKS_PASSED");
}

main().catch((err) => {
  console.error("LEDGER_DB_PRIV_FAILED:", err?.message ?? err);
  process.exit(1);
});
