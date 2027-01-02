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

function parseBoolean(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new Error(`Invalid boolean value for ${name} (expected 'true' or 'false')`);
}

export function loadConfig(env = process.env) {
  const paymentsBaseUrl = requireUrl(env, "PAYMENTS_BASE_URL");
  const receiverBaseUrl = requireUrl(env, "RECEIVER_BASE_URL");
  const webhookTargetUrl = requireUrl(env, "DASHBOARD_WEBHOOK_URL");
  const demoMode = parseBoolean(env, "DEMO_MODE", false);
  const signupEnabled = parseBoolean(env, "PAYMENTS_AUTH_SIGNUP_ENABLED", false);
  const cookieSecure = parseBoolean(env, "DASHBOARD_COOKIE_SECURE", false);
  // PAYMENTS_ADMIN_TOKEN is ONLY required (and retained) when DEMO_MODE=true.
  const paymentsAdminToken = demoMode ? requireSecret(env, "PAYMENTS_ADMIN_TOKEN", 24) : null;
  const receiverAdminToken = requireSecret(env, "RECEIVER_ADMIN_TOKEN", 24);
  const demoMaxAmountRupees = parsePositiveInt(env, "DEMO_MAX_AMOUNT_RUPEES", 1000);
  if (demoMaxAmountRupees > 100_000) {
    throw new Error("Invalid value for DEMO_MAX_AMOUNT_RUPEES (must be <= 100000)");
  }

  return {
    port: parsePositiveInt(env, "PORT", 3001),
    paymentsBaseUrl,
    receiverBaseUrl,
    webhookTargetUrl,
    paymentsAdminToken,
    receiverAdminToken,
    signupEnabled,
    cookieSecure,
    sessionCookieMaxAgeSeconds: parsePositiveInt(env, "DASHBOARD_SESSION_TTL_SECONDS", 24 * 60 * 60),
    pollIntervalMs: parsePositiveInt(env, "DASHBOARD_POLL_INTERVAL_MS", 3000),
    balanceRetryCooldownMs: parsePositiveInt(env, "DASHBOARD_BALANCE_RETRY_COOLDOWN_MS", 15000),
    keepAliveMs: parsePositiveInt(env, "DASHBOARD_SSE_KEEPALIVE_MS", 15000),
    maxSseClients: parsePositiveInt(env, "DASHBOARD_MAX_SSE_CLIENTS", 20),
    rateLimitPerMinute: parsePositiveInt(env, "DASHBOARD_RATE_LIMIT_PER_MINUTE", 120),
    upstreamTimeoutMs: parsePositiveInt(env, "DASHBOARD_UPSTREAM_TIMEOUT_MS", 5000),
    allowedHosts: parseAllowedHosts(env, "DASHBOARD_ALLOWED_HOSTS", DEFAULT_ALLOWED_HOSTS),
    demoMode,
    demoSessionTtlMs: parsePositiveInt(env, "DEMO_SESSION_TTL_MS", 30 * 60 * 1000),
    demoMaxActiveSessions: parsePositiveInt(env, "DEMO_MAX_ACTIVE_SESSIONS", 20),
    demoMaxPaymentsPerSession: parsePositiveInt(env, "DEMO_MAX_PAYMENTS_PER_SESSION", 20),
    demoMaxPaymentLinksPerSession: parsePositiveInt(env, "DEMO_MAX_PAYMENT_LINKS_PER_SESSION", 10),
    demoMaxAmountRupees,
    demoCreateSessionLimitPerIp: parsePositiveInt(env, "DEMO_CREATE_SESSION_LIMIT_PER_IP", 5),
    demoCreateSessionWindowMs: parsePositiveInt(env, "DEMO_CREATE_SESSION_WINDOW_MS", 15 * 60 * 1000),
    demoCleanupIntervalMs: parsePositiveInt(env, "DEMO_CLEANUP_INTERVAL_MS", 15_000)
  };
}
