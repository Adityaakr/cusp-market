#!/usr/bin/env -S npx tsx
/**
 * A reference agent that buys one answer on CUSP with x402 and no API key:
 *
 *   1. discover: send the request with no key; the 402 names the price (the most it can cost at --max-tokens) and
 *      every scheme and mint it accepts;
 *   2. decide: refuse unless the price fits under --max-usdc (the whole run's cap) and what is left of it;
 *   3. pay: one TransferChecked of exactly that price from the wallet's CUSP USDC (or Circle USDC), signed locally;
 *      the gateway pays the transaction fee, so the wallet needs no SOL;
 *   4. answer: resend with PAYMENT-SIGNATURE; the 200 carries the answer, the `cusp` receipt and PAYMENT-RESPONSE;
 *   5. check: the receipt and countersignature against the request sent and the answer received, then once more by
 *      request id against the gateway's stored copy.
 *
 *   CUSP_WALLET=~/.config/solana/id.json npx tsx agents/examples/x402-agent.ts --max-usdc 0.01 "Name three uses of a signed receipt."
 *
 * With --scheme upto, step 3 escrows that price instead and the gateway returns what the answer did not cost before it
 * answers. For several questions from one deposit, see x402-session.ts.
 *
 * Flags: --model (default cusp/auto), --max-tokens (default 256), --max-usdc (required: the spend cap), --scheme (exact,
 * the default, or upto), --json.
 * Environment: CUSP_WALLET (a Solana keypair file, required), CUSP_API_URL (default the public gateway).
 * Exit codes: 0 answered and the receipt checks out, 1 error, 2 refused (price above the cap), 3 receipt check failed.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { CuspBuyer } from "@cusp/sdk/buyer";
import { selectOffer, X402Client, X402SpendError } from "@cusp/sdk/x402";
import { Keypair } from "@solana/web3.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { model: { type: "string", default: "cusp/auto" }, "max-tokens": { type: "string", default: "256" }, "max-usdc": { type: "string" }, scheme: { type: "string", default: "exact" }, json: { type: "boolean", default: false } },
});

const say = (s: string) => (values.json ? undefined : console.log(s));
const fail = (code: number, msg: string, extra: Record<string, unknown> = {}) => {
  if (values.json) console.log(JSON.stringify({ ok: false, error: msg, ...extra }));
  else console.error(`x402-agent: ${msg}`);
  process.exit(code);
};

const question = positionals.join(" ").trim();
if (!question) fail(1, 'ask something: x402-agent --max-usdc 0.01 "your question"');
if (!values["max-usdc"] || !/^\d+(\.\d{1,6})?$/.test(values["max-usdc"])) fail(1, "--max-usdc is required (the spend cap, in USDC, up to 6 decimals)");
if (!process.env.CUSP_WALLET) fail(1, "set CUSP_WALLET to a Solana keypair file that holds CUSP USDC or Circle USDC");
const maxTokens = Number(values["max-tokens"]);
if (!Number.isInteger(maxTokens) || maxTokens < 1) fail(1, "--max-tokens must be a positive whole number");

const scheme = values.scheme === "upto" ? "upto" : "exact";
if (values.scheme !== scheme) fail(1, "--scheme must be exact or upto");

const capMicro = BigInt(Math.round(Number(values["max-usdc"]) * 1e6));
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.CUSP_WALLET!.replace(/^~(?=\/)/, process.env.HOME ?? "~"), "utf8")) as number[]));
const baseUrl = process.env.CUSP_API_URL;
const usdc = (micro: bigint | string) => (Number(micro) / 1e6).toFixed(6);
const request = { model: values.model!, messages: [{ role: "user" as const, content: question }], max_tokens: maxTokens };

const client = new X402Client({ payer, baseUrl, maxTotalMicro: capMicro, scheme });
say(`wallet  ${payer.publicKey.toBase58()}`);
say(`cap     ${usdc(capMicro)} USDC`);

// 1-2. Discover the price and decide, before anything is signed.
const pr = await client.quote(request).catch((e: Error) => fail(1, `price discovery failed: ${e.message}`));
let offer;
try {
  offer = selectOffer(pr!, scheme, { maxMicro: capMicro });
} catch (e) {
  fail(e instanceof X402SpendError ? 2 : 1, (e as Error).message, { offers: pr!.accepts.map((a) => ({ scheme: a.scheme, amount: a.amount, asset: a.asset })) });
}
say(`price   ${usdc(offer!.amount)} USDC at most for ${maxTokens} tokens of ${request.model} (${scheme}, ${offer!.asset.slice(0, 4)}…)`);

// 3-4. Pay and get the answer.
const r = await client.chat(request).catch((e: Error) => fail(e instanceof X402SpendError ? 2 : 1, e.message));
const cusp = r!.cusp;
const answer = r!.completion.choices[0]?.message.content ?? "";

// 5. Check: against what was sent and received, then the gateway's stored copy.
const stored = cusp ? await new CuspBuyer({ baseUrl }).verifyReceipt({ requestId: cusp.requestId }).catch((e: Error) => ({ receiptOk: false, failedChecks: [e.message] })) : { receiptOk: false, failedChecks: ["no cusp object"] };
const ok = r!.check.ok && stored.receiptOk;
const result = {
  ok,
  answer,
  model: cusp?.model ?? null,
  fallbackReason: cusp?.fallback_reason ?? null,
  provider: cusp?.provider ?? null,
  tier: cusp?.tier ?? null,
  requestId: cusp?.requestId ?? null,
  paidMicro: r!.paidMicro,
  billedMicro: cusp?.costMicro ?? null,
  spentMicro: r!.spentMicro,
  capMicro: capMicro.toString(),
  asset: r!.asset,
  paymentTransaction: r!.payment?.transaction ?? null,
  explorer: r!.payment?.transaction ? `https://explorer.solana.com/tx/${r!.payment.transaction}?cluster=devnet` : null,
  receiptOk: r!.check.ok,
  failedChecks: r!.check.checks.filter((c) => !c.ok).map((c) => c.name),
  storedReceiptOk: stored.receiptOk,
  storedFailedChecks: stored.failedChecks,
};
if (values.json) console.log(JSON.stringify(result, null, 2));
else {
  console.log(`\n${answer}\n`);
  console.log(`model   ${result.model}${result.fallbackReason ? ` (fallback: ${result.fallbackReason})` : ""}`);
  console.log(`by      ${result.provider}, tier ${result.tier}`);
  console.log(`paid    ${usdc(result.paidMicro)} USDC (billed ${usdc(result.billedMicro ?? "0")}), ${usdc(capMicro - BigInt(result.spentMicro))} left of the cap`);
  if (result.explorer) console.log(`tx      ${result.explorer}`);
  console.log(`receipt ${result.receiptOk ? "checks out" : `FAILED: ${result.failedChecks.join(", ")}`} against this request and answer; stored copy ${result.storedReceiptOk ? "checks out" : `FAILED: ${result.storedFailedChecks.join(", ")}`}`);
  console.log("        signed tier: the provider claimed this model for this exact request and answer; it does not prove the model ran");
}
process.exit(ok ? 0 : 3);
