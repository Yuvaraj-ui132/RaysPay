export const ALLOWED_SCENARIOS = Object.freeze([
  "success",
  "insufficient_funds",
  "bank_timeout",
  "late_callback",
  "duplicate_callback",
  "out_of_order",
  "random"
]);

function requireUrl(env, name) {
  const raw = (env[name] ?? "").trim();
  if (!raw) {
    throw new Error(`Fail-closed startup error: ${name} is required`);
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Fail-closed startup error: ${name} must be a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Fail-closed startup error: ${name} must use http or https`);
  }
  return raw.replace(/\/+$/, "");
}

function requireSecret(env, name, minLength) {
  const raw = (env[name] ?? "").trim();
  if (!raw) {
    throw new Error(`Fail-closed startup error: ${name} is required`);
  }
  if (raw.toLowerCase() === "change-me") {
    throw new Error(`Fail-closed startup error: ${name} must not be 'change-me'`);
  }
  if (Buffer.byteLength(raw, "utf8") < minLength) {
    throw new Error(`Fail-closed startup error: ${name} must be at least ${minLength} bytes`);
  }
  return raw;
}

function parsePositiveInt(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`Invalid positive integer for ${name}`);
  }
  return n;
}

export const DEFAULT_ALLOWED_HOSTS = Object.freeze([
  "localhost",
  "127.0.0.1",
  "::1",
  "dashboard"
]);

function parseAllowedHosts(env, name, defaults) {
  const raw = env[name];
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return [...defaults];
  }
  const hosts = String(raw)
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (hosts.length === 0) {
    throw new Error(`Invalid empty value for ${name}`);
  }
  return hosts;
}

export function loadConfig(env = process.env) {
  const paymentsBaseUrl = requireUrl(env, "PAYMENTS_BASE_URL");
  const ledgerBaseUrl = requireUrl(env, "LEDGER_BASE_URL");
  const receiverBaseUrl = requireUrl(env, "RECEIVER_BASE_URL");
  const webhookTargetUrl = requireUrl(env, "DASHBOARD_WEBHOOK_URL");
  const paymentsAdminToken = requireSecret(env, "PAYMENTS_ADMIN_TOKEN", 24);
  const ledgerJwtSecret = requireSecret(env, "LEDGER_JWT_SECRET", 32);

  return {
    port: parsePositiveInt(env, "PORT", 3001),
    paymentsBaseUrl,
    ledgerBaseUrl,
    receiverBaseUrl,
    webhookTargetUrl,
    paymentsAdminToken,
    ledgerJwtSecret,
    ledgerJwtIssuer: (env.LEDGER_JWT_ISSUER ?? "ledgerguard").trim() || "ledgerguard",
    pollIntervalMs: parsePositiveInt(env, "DASHBOARD_POLL_INTERVAL_MS", 3000),
    keepAliveMs: parsePositiveInt(env, "DASHBOARD_SSE_KEEPALIVE_MS", 15000),
    maxSseClients: parsePositiveInt(env, "DASHBOARD_MAX_SSE_CLIENTS", 20),
    rateLimitPerMinute: parsePositiveInt(env, "DASHBOARD_RATE_LIMIT_PER_MINUTE", 120),
    upstreamTimeoutMs: parsePositiveInt(env, "DASHBOARD_UPSTREAM_TIMEOUT_MS", 5000),
    allowedHosts: parseAllowedHosts(env, "DASHBOARD_ALLOWED_HOSTS", DEFAULT_ALLOWED_HOSTS)
  };
}
