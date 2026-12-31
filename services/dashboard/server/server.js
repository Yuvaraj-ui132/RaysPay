import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDashboardApp } from "./app.js";
import { loadConfig } from "./config.js";
import { bootstrapMerchant, disableLeftoverDemoMerchants } from "./demo.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const staticDir = path.resolve(__dirname, "..", "dist");

async function main() {
  const config = loadConfig(process.env);
  let merchantState = null;

  if (config.demoMode) {
    await disableLeftoverDemoMerchants({ config });
  } else {
    merchantState = await bootstrapMerchant({
      config,
      name: "Rayspay Live Dashboard Demo"
    });
  }

  const { app, close } = createDashboardApp({ config, merchantState, staticDir });

  const server = app.listen(config.port, "0.0.0.0", () => {
    console.log(
      JSON.stringify({
        level: "info",
        msg: "dashboard_started",
        port: config.port,
        demoMode: config.demoMode,
        merchantId: merchantState?.merchantId ?? null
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
