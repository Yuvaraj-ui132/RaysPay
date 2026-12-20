import { createHmac } from "node:crypto";

export function mintLedgerJwt(secret, issuer, nowMs = Date.now()) {
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const nowSec = Math.floor(nowMs / 1000);
  const header = encode({ alg: "HS256", typ: "JWT" });
  const payload = encode({
    sub: "rayspay-payments",
    roles: ["OPS_MAKER"],
    iss: issuer,
    iat: nowSec,
    exp: nowSec + 60
  });
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

export async function readLedgerBalances({ ledgerBaseUrl, ledgerJwtSecret, ledgerJwtIssuer, merchantId, timeoutMs = 5000, fetchFn = globalThis.fetch }) {
  const token = mintLedgerJwt(ledgerJwtSecret, ledgerJwtIssuer);
  const wanted = new Map([
    ["RAYSPAY-CLEARING", "clearingPaise"],
    [`RAYSPAY-MERCHANT-${merchantId}`, "merchantPaise"],
    ["RAYSPAY-FEES", "feesPaise"]
  ]);
  const balances = { clearingPaise: 0, merchantPaise: 0, feesPaise: 0 };
  let found = 0;

  for (let page = 0; page < 20; page++) {
    const res = await fetchFn(`${ledgerBaseUrl}/api/v1/accounts?page=${page}&size=100`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) {
      throw new Error(`Ledger query failed with HTTP ${res.status}`);
    }
    const json = await res.json();
    for (const acct of json?.content ?? []) {
      const field = wanted.get(acct?.code);
      if (field) {
        balances[field] = Number(acct.balancePaise ?? 0);
        found++;
      }
    }
    if (found >= wanted.size || json?.last) {
      break;
    }
  }

  return balances;
}
