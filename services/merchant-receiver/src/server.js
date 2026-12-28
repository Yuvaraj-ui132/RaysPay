import { DEFAULT_ALLOWED_HOSTS, createReceiverServer } from "./app.js";

const port = Number(process.env.PORT || 4001);
const adminToken = (process.env.RECEIVER_ADMIN_TOKEN || "").trim();
const secretsFile = (process.env.RECEIVER_SECRETS_FILE || "").trim() || null;
const maxEvents = Number(process.env.RECEIVER_MAX_EVENTS || 1000);
const toleranceMs = Number(process.env.RECEIVER_TIMESTAMP_TOLERANCE_MS || 300_000);
const rawAllowedHosts = process.env.RECEIVER_ALLOWED_HOSTS;
const allowedHosts = rawAllowedHosts && rawAllowedHosts.trim() !== ""
  ? rawAllowedHosts.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean)
  : [...DEFAULT_ALLOWED_HOSTS];

const { server } = createReceiverServer({ adminToken, secretsFile, maxEvents, toleranceMs, allowedHosts });

server.listen(port, "0.0.0.0", () => {
  console.log(JSON.stringify({ level: "info", msg: "merchant_receiver_started", port }));
});

function shutdown(signal) {
  console.log(JSON.stringify({ level: "info", msg: "merchant_receiver_stopping", signal }));
  server.close(() => process.exit(0));
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
