// Preflight check for external MongoDB (must be a replica set) and Redis.
// Runs inside the hookmend image so it reuses the exact installed mongodb and ioredis drivers.
// Never prints connection strings, URIs, or passwords.

import { MongoClient } from "mongodb";
import { Redis } from "ioredis";

function sanitizeError(err) {
  const msg = String(err?.message || err || "unknown error");
  return msg
    .replace(/mongodb(\+srv)?:\/\/\S+/gi, "mongodb://[redacted]")
    .replace(/rediss?:\/\/\S+/gi, "redis://[redacted]");
}

async function checkMongo() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI must be set");
  }
  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 10_000,
    connectTimeoutMS: 10_000
  });
  try {
    await client.connect();
    const hello = await client.db().admin().command({ hello: 1 });
    if (typeof hello?.setName !== "string" || hello.setName.trim().length === 0) {
      console.error(
        "ERROR: MongoDB must be configured as a replica set (Hookmend change streams require a replica set). Server did not report a replica set name."
      );
      process.exit(1);
    }
    const usesTls = /^mongodb\+srv:/i.test(uri) || /[?&](tls|ssl)=true\b/i.test(uri);
    console.log(`OK: MongoDB replica set verified (setName=${hello.setName}, tls=${usesTls ? "yes" : "no"}).`);
  } finally {
    await client.close().catch(() => {});
  }
}

async function checkRedis() {
  const url = process.env.REDIS_URL;
  if (!url) {
    throw new Error("REDIS_URL must be set");
  }
  const usesTls = /^rediss:/i.test(url);
  const redis = new Redis(url, {
    connectTimeout: 10_000,
    maxRetriesPerRequest: 1,
    lazyConnect: true
  });
  // Suppress unhandled error events; connection failure is reported once below.
  redis.on("error", () => {});
  try {
    await redis.connect();
    const reply = await redis.ping();
    if (reply !== "PONG") {
      throw new Error(`Unexpected PING reply: ${reply}`);
    }
    console.log(`OK: Redis PING verified (tls=${usesTls ? "yes" : "no"}).`);
  } finally {
    redis.disconnect();
  }
}

async function main() {
  await checkMongo();
  await checkRedis();
}

main().catch((err) => {
  console.error("ERROR: External MongoDB/Redis preflight failed:", sanitizeError(err));
  process.exit(1);
});
