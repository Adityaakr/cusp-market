/**
 * Pays CUSP's front door with the x402 TypeScript reference client, one scheme per run. front-door-worker.ts copies this
 * file next to the pinned `@x402/*` packages and runs it there; it is not part of the api package.
 *
 *   node x402-reference-client.mjs <url> <keypair.json> <rpc> <scheme> <operator|-> <requests> <body>
 *
 * scheme: `upto`, `batch-settlement` (client vouchers) or `batch-settlement:server`. A batch run ends with the client's
 * own refund. Prints one JSON line.
 */
import { readFileSync } from "node:fs";

import { createKeyPairSignerFromBytes } from "@solana/kit";
import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { BatchSvmScheme } from "@x402/svm/batch-settlement/client";
import { UptoSvmScheme } from "@x402/svm/upto/client";

const [url, keyFile, rpcUrl, scheme, operator, requests, body] = process.argv.slice(2);
const signer = await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(keyFile, "utf8"))));
const network = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
// The local validator holds USDC at its mainnet address, which is not a default asset under the devnet id.
const asset = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const batch = scheme.startsWith("batch-settlement")
  ? new BatchSvmScheme(signer, { rpcUrl, depositAmount: "20000", ...(operator === "-" ? {} : { serverSignedChannelsPolicy: { allowedOperators: [operator], allowedAssets: [{ network, asset, maxDeposit: "1000000" }] } }) })
  : null;
const client = new x402Client();
client.setSpendControls({ allowedAssets: [{ network, asset, maxAmountPerPayment: "1000000" }] });
client.register(network, batch ?? new UptoSvmScheme(signer, { rpcUrl }));
if (batch) client.registerPolicy(batch.paymentPolicy);
const pay = wrapFetchWithPayment(fetch, client);

const answers = [];
for (let i = 0; i < Number(requests); i++) {
  const r = await pay(url, { method: "POST", headers: { "content-type": "application/json" }, body });
  const h = r.headers.get("payment-response");
  answers.push({ status: r.status, charged: r.headers.get("x-cusp-charged"), channel: r.headers.get("x-cusp-channel"), response: h ? decodePaymentResponseHeader(h) : null, body: r.ok ? undefined : (await r.text()).slice(0, 400) });
}
let refund = null;
if (batch) refund = await batch.refund(url).catch((e) => ({ success: false, error: String(e?.message ?? e) }));
console.log(JSON.stringify({ answers, refund }));
