import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDashboardApp } from "./app.js";
import { loadConfig } from "./config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const staticDir = path.resolve(__dirname, "..", "dist");

async function bootstrapDemoMerchant(config) {
  const merchantRes = await fetch(`${config.paymentsBaseUrl}/internal/merchants`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Token": config.paymentsAdminToken
    },
    body: JSON.stringify({ name: "Rayspay Live Dashboard Demo" }),
    signal: AbortSignal.timeout(config.upstreamTimeoutMs)
  });
  if (merchantRes.status !== 201) {
    throw new Error(`Failed to bootstrap demo merchant (HTTP ${merchantRes.status})`);
  }
  const merchant = await merchantRes.json();
  if (!merchant?.merchantId || !merchant?.apiKey) {
    throw new Error("Payments service returned an incomplete merchant record");
  }

  const epRes = await fetch(`${config.paymentsBaseUrl}/v1/webhook-endpoints`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${merchant.apiKey}`,
      "Idempotency-Key": randomUUID()
    },
    body: JSON.stringify({ url: config.webhookTargetUrl }),
    signal: AbortSignal.timeout(config.upstreamTimeoutMs)
  });
  if (epRes.status !== 201) {
    throw new Error(`Failed to register demo webhook endpoint (HTTP ${epRes.status})`);
  }
  const ep = await epRes.json();
  let webhookSecret = typeof ep?.outgoingSecret === "string" && ep.outgoingSecret.trim()
    ? ep.outgoingSecret.trim()
    : null;
  if (!webhookSecret && ep?.id) {
    const rotRes = await fetch(`${config.paymentsBaseUrl}/v1/webhook-endpoints/${ep.id}/rotate-secret`, {
      method: "POST",
      headers: { Authorization: `Bearer ${merchant.apiKey}` },
      signal: AbortSignal.timeout(config.upstreamTimeoutMs)
    });
    if (rotRes.status !== 200) {
      throw new Error(`Failed to rotate demo webhook secret (HTTP ${rotRes.status})`);
    }
    const rot = await rotRes.json();
    webhookSecret = typeof rot?.outgoingSecret === "string" && rot.outgoingSecret.trim()
      ? rot.outgoingSecret.trim()
      : null;
  }
  if (!webhookSecret) {
    throw new Error("Payments service did not return a per-merchant webhook secret");
  }

  const recvRes = await fetch(`${config.receiverBaseUrl}/internal/merchants/${merchant.merchantId}/webhook-secret`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Receiver-Admin-Token": config.receiverAdminToken
    },
    body: JSON.stringify({ secret: webhookSecret }),
    signal: AbortSignal.timeout(config.upstreamTimeoutMs)
  });
  if (recvRes.status !== 200) {
    throw new Error(`Failed to register demo webhook secret with receiver (HTTP ${recvRes.status})`);
  }

  // API key and webhook secret stay strictly server-side; never logged or returned to browsers.
  return { merchantId: merchant.merchantId, apiKey: merchant.apiKey };
}

async function main() {
  const config = loadConfig(process.env);
  const merchantState = await bootstrapDemoMerchant(config);
  const { app, close } = createDashboardApp({ config, merchantState, staticDir });

  const server = app.listen(config.port, "0.0.0.0", () => {
    console.log(
      JSON.stringify({
        level: "info",
        msg: "dashboard_started",
        port: config.port,
        merchantId: merchantState.merchantId
      })
    );
  });

  function shutdown(signal) {
    console.log(JSON.stringify({ level: "info", msg: "dashboard_stopping", signal }));
    close();
    server.close(() => process.exit(0));
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error(JSON.stringify({ level: "error", msg: "dashboard_fatal", error: err?.message ?? "startup failed" }));
  process.exit(1);
});
