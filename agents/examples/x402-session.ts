#!/usr/bin/env -S npx tsx
/**
 * A reference agent that asks several questions on CUSP from one deposit, with x402 and no API key:
 *
 *   1. open: the first question puts --deposit-usdc from the wallet in a payment channel (one transaction, whose fee and
 *      rent CUSP pays, so the wallet needs no SOL) and pays for itself from it;
 *   2. ask: every question after that is paid with a signature, and charged what its answer cost;
 *   3. check: each charge against the signed receipt and CUSP's voucher for the running total; a mismatch stops the run;
 *   4. refund: the channel is closed and what was not used goes back to the wallet.
 *
 *   CUSP_WALLET=~/.config/solana/id.json npx tsx agents/examples/x402-session.ts --deposit-usdc 0.05 \
 *     "Name three uses of a signed receipt." "Which of them matters most?"
 *
 * Flags: --deposit-usdc (required: the most this run can spend), --model (default cusp/auto), --max-tokens (default
 * 256), --keep-open (skip the refund: the next run goes on with the same channel), --json.
 * Environment: CUSP_WALLET (a Solana keypair file, required), CUSP_API_URL (default the public gateway), CUSP_X402_STATE
 * (the folder the session is kept in, default ~/.cusp/x402-sessions).
 * Exit codes: 0 every answer checks out, 1 error, 2 refused (a price above the deposit), 3 a receipt check failed.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { X402SpendError } from "@cusp/sdk/x402";
import { X402Session } from "@cusp/sdk/x402-session";
import { Keypair } from "@solana/web3.js";

import { FileX402SessionStore } from "../src/pay/session-file";

const { values, positionals: questions } = parseArgs({
  allowPositionals: true,
  options: { "deposit-usdc": { type: "string" }, model: { type: "string", default: "cusp/auto" }, "max-tokens": { type: "string", default: "256" }, "keep-open": { type: "boolean", default: false }, json: { type: "boolean", default: false } },
});
const say = (s: string) => (values.json ? undefined : console.log(s));
const fail = (code: number, msg: string): never => {
  if (values.json) console.log(JSON.stringify({ ok: false, error: msg }));
  else console.error(`x402-session: ${msg}`);
  process.exit(code);
};
const usdc = (micro: bigint | string) => (Number(micro) / 1e6).toFixed(6);

if (!questions.length) fail(1, 'ask something: x402-session --deposit-usdc 0.05 "first question" "second question"');
if (!values["deposit-usdc"] || !/^\d+(\.\d{1,6})?$/.test(values["deposit-usdc"]) || Number(values["deposit-usdc"]) <= 0) fail(1, "--deposit-usdc is required (the most this run can spend, in USDC, up to 6 decimals)");
if (!process.env.CUSP_WALLET) fail(1, "set CUSP_WALLET to a Solana keypair file that holds CUSP USDC or Circle USDC");
const maxTokens = Number(values["max-tokens"]);
if (!Number.isInteger(maxTokens) || maxTokens < 1) fail(1, "--max-tokens must be a positive whole number");

const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.CUSP_WALLET!.replace(/^~(?=\/)/, process.env.HOME ?? "~"), "utf8")) as number[]));
const depositMicro = BigInt(Math.round(Number(values["deposit-usdc"]) * 1e6));
const store = new FileX402SessionStore(payer.publicKey.toBase58(), process.env.CUSP_X402_STATE);
const session = new X402Session({ payer, depositMicro, baseUrl: process.env.CUSP_API_URL, store });
say(`wallet  ${payer.publicKey.toBase58()}`);
say(`session ${store.path}`);

const answers: Record<string, unknown>[] = [];
const messages: { role: "user" | "assistant"; content: string }[] = [];
let ok = true;
let problem: { code: number; message: string } | null = null;
for (const question of questions) {
  messages.push({ role: "user", content: question });
  try {
    const r = await session.chat({ model: values.model!, messages: [...messages], max_tokens: maxTokens });
    const answer = r.completion.choices[0]?.message.content ?? "";
    messages.push({ role: "assistant", content: answer });
    ok &&= r.check.ok;
    answers.push({ question, answer, model: r.cusp?.model ?? null, requestId: r.cusp?.requestId ?? null, chargedMicro: r.chargedMicro, spentMicro: r.spentMicro, transaction: r.transaction, receiptOk: r.check.ok });
    say(`\n${question}\n${answer}\n`);
    say(`charged ${usdc(r.chargedMicro)} USDC${r.transaction ? ` (deposit ${r.transaction})` : ", no transaction"}; ${usdc(r.spentMicro)} of ${usdc(r.depositMicro)} used; receipt ${r.check.ok ? "checks out" : "FAILED"}`);
  } catch (e) {
    problem = { code: e instanceof X402SpendError ? 2 : 1, message: (e as Error).message };
    break;
  }
}

// Whatever happened, the rest of the deposit goes back unless it was asked to stay.
let refund: Awaited<ReturnType<X402Session["refund"]>> | null = null;
const now = await session.current();
if (!values["keep-open"] && now && now.status !== "closed") {
  refund = await session.refund().catch((e: Error) => {
    problem ??= { code: 1, message: `the refund failed, run again to retry: ${e.message}` };
    return null;
  });
  if (refund) say(`\nrefund  ${usdc(refund.refundedMicro)} USDC back to the wallet, ${usdc(refund.chargedMicro)} spent${refund.transaction ? ` (${refund.transaction})` : ""}`);
}
if (values.json) console.log(JSON.stringify({ ok: ok && !problem, ...(problem ? { error: problem.message } : {}), channel: now?.channel ?? null, answers, refund }, null, 2));
else if (problem) console.error(`x402-session: ${problem.message}`);
process.exit(problem ? problem.code : ok ? 0 : 3);
