// The x402 TypeScript reference client against CUSP's front door: @x402/fetch wrapping fetch with an x402Client
// that has @x402/svm's `upto` scheme registered. Run by front-door-e2e.ts from a directory where @x402/fetch,
// @x402/svm and @solana/kit are installed (scripts/sf-front-door.sh pins the versions).
//
//   node x402-ts-client.mjs URL KEYPAIR_JSON RPC_URL BODY
//
// Prints {status, body, paymentResponse, charged} as JSON.
import { readFileSync } from "node:fs";

import { createKeyPairSignerFromBytes } from "@solana/kit";
import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { UptoSvmScheme } from "@x402/svm/upto/client";

const [url, keyFile, rpcUrl, body] = process.argv.slice(2);
const signer = await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(keyFile, "utf8"))));
const client = new x402Client().register("solana:*", new UptoSvmScheme(signer, { rpcUrl }));
// The local validator carries USDC at its mainnet address but is advertised under the devnet CAIP-2 id (the only ids
// the reference clients resolve), where that address is not a default asset: opt it in, capped at 0.10 USDC a call.
// On mainnet USDC is a default asset and needs no opt-in.
client.setSpendControls({
  allowedAssets: [{ network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", maxAmountPerPayment: "100000" }],
});
const pay = wrapFetchWithPayment(fetch, client);
const res = await pay(url, { method: "POST", headers: { "content-type": "application/json" }, body });
const text = await res.text();
const pr = res.headers.get("payment-response");
console.log(JSON.stringify({ status: res.status, body: text, paymentResponse: pr ? decodePaymentResponseHeader(pr) : null, charged: res.headers.get("x-cusp-charged") }));
