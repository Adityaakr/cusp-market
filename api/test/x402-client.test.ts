/**
 * The SDK's x402 client (`@cusp/sdk/x402`, used by the reference agent and the stdio MCP server) builds payments the
 * gateway accepts: its `exact` transaction passes `verifyExact` unchanged, and an edited one does not.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair } from "@solana/web3.js";
import { buildExactPayment, selectExact, X402SpendError, type PaymentRequired } from "@cusp/sdk/x402";

import { exactRequirements, parsePaymentHeader, paymentRequired, verifyExact, X402Error, type ExactTerms } from "../src/payments/x402";

const terms: ExactTerms = {
  network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
  asset: "2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum",
  decimals: 6,
  payTo: Keypair.generate().publicKey.toBase58(),
  feePayer: Keypair.generate().publicKey.toBase58(),
  maxTimeoutSeconds: 60,
};
const hints = { blockhash: "8Pv4ZjQUtqjZSdfdmT4LPxb7EUtBW44D3YCLYrmXkAD7", lastValidBlockHeight: 1 };
const offered = (amount: bigint) => paymentRequired("https://api.test/v1/chat/completions", "CUSP inference", [exactRequirements(terms, amount, hints)]) as unknown as PaymentRequired;

test("x402 client: the exact payment it builds passes the gateway's static checks", () => {
  const payer = Keypair.generate();
  const offer = selectExact(offered(164n), { maxMicro: 1000n, assets: [terms.asset] });
  const header = buildExactPayment(offer, payer);
  const v = verifyExact(parsePaymentHeader(header), terms, 164n);
  assert.equal(v.payer, payer.publicKey.toBase58());
  assert.equal(v.amount, 164n);
});

test("x402 client: refuses a price above its cap, and an edited payment fails the gateway's checks", () => {
  assert.throws(() => selectExact(offered(5000n), { maxMicro: 1000n, assets: [terms.asset] }), X402SpendError);
  const offer = selectExact(offered(164n), { maxMicro: 1000n, assets: [terms.asset] });
  const header = buildExactPayment(offer, Keypair.generate());
  // Asked for more than the transfer pays.
  assert.throws(() => verifyExact(parsePaymentHeader(header), terms, 165n), X402Error);
  // Another fee payer.
  assert.throws(() => verifyExact(parsePaymentHeader(header), { ...terms, feePayer: Keypair.generate().publicKey.toBase58() }, 164n), X402Error);
});

test("x402 client: two payments of the same price under one blockhash are different transactions, both valid", () => {
  const payer = Keypair.generate();
  const offer = selectExact(offered(11n), { maxMicro: 1000n, assets: [terms.asset] });
  const seen = new Set<string>();
  for (let i = 0; i < 8; i++) {
    const header = buildExactPayment(offer, payer);
    verifyExact(parsePaymentHeader(header), terms, 11n);
    seen.add(header);
  }
  // A random offset in 10000 values: eight identical draws would be a broken generator.
  assert.ok(seen.size >= 7, `only ${seen.size} distinct payments in 8`);
});
