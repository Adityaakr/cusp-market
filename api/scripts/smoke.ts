/**
 * Smoke-test a running gateway as a new user would: wallet sign-in with a throwaway key, an API key, then one streamed
 * request per live model with the receipt and countersignature checked locally by the SDK.
 *
 *   npx tsx scripts/smoke.ts https://api.cusp.fi
 *   CUSP_SMOKE_OUT=result.json npx tsx scripts/smoke.ts http://127.0.0.1:18787
 */
import { writeFileSync } from "node:fs";

import { ed25519 } from "@noble/curves/ed25519";
import { Keypair } from "@solana/web3.js";

import { encodeBase58 } from "@cusp/sdk/base58";
import { receiptV1Hash, verifyCountersignature, verifyReceiptV1, type Countersignature, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

const base = (process.argv[2] ?? "http://127.0.0.1:18787").replace(/\/$/, "");
const prompt = process.env.CUSP_SMOKE_PROMPT ?? "In one sentence, what is a signed receipt for an AI answer?";

interface Meta {
  provider: string;
  tier: string;
  costMicro: string;
  receipt: SignedReceiptV1 | null;
  countersignature: Countersignature | null;
  checks: { name: string; ok: boolean }[];
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(base + path, init);
  const body = (await r.json()) as T & { error?: { message: string } };
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${body.error?.message ?? ""}`);
  return body;
}

async function main(): Promise<void> {
  const wallet = Keypair.generate();
  const ch = await json<{ message: string; token: string }>("/v1/auth/challenge", { method: "POST", body: JSON.stringify({ wallet: wallet.publicKey.toBase58() }) });
  const signature = encodeBase58(ed25519.sign(new TextEncoder().encode(ch.message), wallet.secretKey.slice(0, 32)));
  const signin = await json<{ session: string; balance: { creditsMicro: string } }>("/v1/auth/verify", { method: "POST", body: JSON.stringify({ ...ch, signature }) });
  // Starter credits go to the first few new wallets per network per day; after that a new user claims from the faucet.
  if (signin.balance.creditsMicro === "0") await json("/v1/credits/faucet", { method: "POST", headers: { authorization: `Bearer ${signin.session}` } });
  const { key } = await json<{ key: string }>("/v1/keys", { method: "POST", headers: { authorization: `Bearer ${signin.session}` }, body: JSON.stringify({ name: "smoke" }) });
  console.log(`signed in ${wallet.publicKey.toBase58().slice(0, 8)}…, starter credits ${signin.balance.creditsMicro} micro-USDC`);

  const models = await json<{ data: { id: string; cusp: { endpoints: number; auto?: boolean } }[] }>("/v1/models");
  const live = models.data.filter((m) => m.cusp.endpoints > 0 && !m.cusp.auto).map((m) => m.id);
  const results: Record<string, unknown>[] = [];
  let failed = 0;
  for (const model of live) {
    const t0 = Date.now();
    const r = await fetch(`${base}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-cusp-traffic": "internal" }, body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], stream: true, max_tokens: 600, fallbacks: false }) });
    if (!r.ok) {
      failed++;
      results.push({ model, error: `HTTP ${r.status} ${await r.text()}` });
      console.log(`✗ ${model}: HTTP ${r.status}`);
      continue;
    }
    let answer = "";
    let meta: Meta | null = null;
    let ttft = 0;
    let thought = 0;
    let finish = "";
    for (const block of (await r.text()).split("\n\n")) {
      const d = block.replace(/^data:\s*/, "").trim();
      if (!d || d === "[DONE]") continue;
      const c = JSON.parse(d) as { choices?: { delta?: { content?: string; reasoning?: string; reasoning_content?: string }; finish_reason?: string | null }[]; cusp?: Meta };
      if (c.cusp) meta = c.cusp;
      const piece = c.choices?.[0]?.delta?.content ?? "";
      thought += (c.choices?.[0]?.delta?.reasoning ?? c.choices?.[0]?.delta?.reasoning_content ?? "").length;
      finish = c.choices?.[0]?.finish_reason ?? finish;
      if (piece && !ttft) ttft = Date.now() - t0;
      answer += piece;
    }
    const v = meta?.receipt ? verifyReceiptV1(meta.receipt) : null;
    const cs = meta?.countersignature ? verifyCountersignature(meta.countersignature) && meta.countersignature.receiptHash === receiptV1Hash(meta.receipt!.receipt) : false;
    const ok = !!meta && meta.checks.every((c) => c.ok) && !!v?.ok && cs && answer.trim().length > 0;
    if (!ok) failed++;
    const rc = meta?.receipt?.receipt;
    results.push({ model, ok, answer: answer.trim(), tier: meta?.tier, costMicro: meta?.costMicro, servedVia: rc?.servedVia, upstream: rc?.upstream, engine: rc?.engine, tokens: rc ? [rc.promptTokens, rc.completionTokens] : null, totalMs: Date.now() - t0, receipt: meta?.receipt, countersignature: meta?.countersignature, gatewayChecks: meta?.checks });
    console.log(`${ok ? "✓" : "✗"} ${model} via ${rc?.servedVia === "upstream" ? rc.upstream : (rc?.engine ?? "?")} · ${meta?.tier} · ${meta?.costMicro} micro-USDC · ${Date.now() - t0} ms\n    ${answer.trim().slice(0, 240) || `no answer text: finish ${finish}, ${thought} characters of thinking`}`);
  }
  const account = await json<{ balance: Record<string, string> }>("/v1/account", { headers: { authorization: `Bearer ${key}` } });
  console.log(`balance after: ${account.balance.creditsMicro} micro-USDC, spent ${account.balance.spentMicro}`);
  if (process.env.CUSP_SMOKE_OUT) writeFileSync(process.env.CUSP_SMOKE_OUT, JSON.stringify({ base, at: new Date().toISOString(), live, results, balance: account.balance }, null, 2));
  if (!live.length) throw new Error("no live models");
  if (failed) throw new Error(`${failed} model(s) failed`);
}

main().catch((e) => {
  console.error("smoke FAILED:", (e as Error).message);
  process.exit(1);
});
