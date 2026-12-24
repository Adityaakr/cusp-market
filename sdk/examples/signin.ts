/**
 * Get an API key with nothing but a fresh Solana key: sign in to the gateway with the wallet, claim the
 * daily credit faucet when the starter credits did not come (they go to the first few new wallets per network each
 * day), then create a key. The wallet seed is kept in CUSP_WALLET (default ./cusp-wallet.json, never commit it).
 *
 *   npx tsx examples/signin.ts            # prints CUSP_API_KEY=cusp_sk_…
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { ed25519 } from "@noble/curves/ed25519";
import { randomBytes } from "@noble/hashes/utils";

import { CuspApi } from "../src/api";
import { publicKeyOf } from "../src/receipt-v1";

const file = process.env.CUSP_WALLET ?? "cusp-wallet.json";
if (!existsSync(file)) writeFileSync(file, JSON.stringify([...randomBytes(32)]), { mode: 0o600 });
const seed = Uint8Array.from(JSON.parse(readFileSync(file, "utf8")) as number[]).slice(0, 32);

const cusp = new CuspApi({ baseUrl: process.env.CUSP_API_URL });
const { account, balance, client } = await cusp.signIn(publicKeyOf({ seed }), (msg) => ed25519.sign(msg, seed));
let credits = balance.creditsMicro;
if (BigInt(credits) < 1_000_000n) {
  try {
    credits = (await client.claimFaucet()).balance.creditsMicro;
  } catch (e) {
    console.error(`faucet: ${(e as Error).message}`);
  }
}
const { key } = await client.createKey("sdk-example");
console.error(`signed in as ${account}; credits ${credits} micro-USDC`);
console.log(`CUSP_API_KEY=${key}`);
