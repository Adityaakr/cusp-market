/**
 * Get an API key with nothing but a fresh Solana key: sign in to the gateway with the wallet (starter test credits),
 * then create a key. The wallet seed is kept in CUSP_WALLET (default ./cusp-wallet.json, never commit it).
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
const { key } = await client.createKey("sdk-example");
console.error(`signed in as ${account}; credits ${balance.creditsMicro} micro-USDC (test value)`);
console.log(`CUSP_API_KEY=${key}`);
