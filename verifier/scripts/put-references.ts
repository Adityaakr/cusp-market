/** Store a reference set in the cusp-verifier Worker: npx tsx scripts/put-references.ts --worker URL --key KEYPAIR --file SET.json */
import { readFileSync } from "node:fs";

import { seedFromSecretKey } from "@cusp/sdk/receipt-v1";

import { signVerifierRequest, VERIFIER_AUTH_HEADER } from "../src/api/contract";
import { checkReferenceSet } from "../src/canary/stored";

const arg = (k: string) => {
  const v = process.argv[process.argv.indexOf(`--${k}`) + 1];
  if (!process.argv.includes(`--${k}`) || !v) throw new Error(`--${k} is required`);
  return v;
};
const body = readFileSync(arg("file"), "utf8");
checkReferenceSet(JSON.parse(body));
const key = seedFromSecretKey(JSON.parse(readFileSync(arg("key"), "utf8")) as number[]);
const r = await fetch(`${arg("worker").replace(/\/+$/, "")}/references`, { method: "POST", headers: { [VERIFIER_AUTH_HEADER]: signVerifierRequest(key, "POST", "/references", body), "content-type": "application/json" }, body });
console.log(r.status, await r.text());
if (!r.ok) process.exit(1);
