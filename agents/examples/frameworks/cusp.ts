/**
 * What every framework example shares: a CUSP key with a spending cap, a fetch that keeps each framework inside it,
 * and a report that checks every answer's receipt.
 *
 *   1. Key. With CUSP_API_KEY, that key is used as it is (its owner set its rules on https://cusp.fi/app/keys).
 *      Otherwise the wallet in CUSP_WALLET (a Solana keypair file; a throwaway one is made in the temp folder when
 *      unset) signs in and creates a key for this run only, with a total cap of CUSP_CAP_MICRO (default 20000 =
 *      0.02 USDC), the same daily cap, and only the run's model allowed. The gateway enforces those rules before any
 *      money is held, so the agent cannot spend past them whatever it does. The key is revoked when the run ends.
 *   2. Budget. `cuspFetch` refuses a request once the run has spent its cap, clamps max_tokens to CUSP_MAX_TOKENS
 *      (default 1024), turns Qwen3's thinking off unless CUSP_THINKING=on (an agent loop wants answers, not long
 *      reasoning), and records each answer's request id, cost, provider, tier, receipt link and what the gateway
 *      says is left.
 *   3. Report. `finish()` checks each answer's receipt (the provider's signature and the gateway's countersignature,
 *      with @cusp/sdk), shows the key's own refusal of a model it may not use, and prints what was spent.
 *
 * Everything runs against the public devnet gateway (https://api.cusp.fi) unless CUSP_API_URL says otherwise. Nothing
 * here sends a Solana transaction.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

import { CUSP_API_URL, CuspApi, CuspApiError } from "@cusp/sdk/api";
import { CuspBuyer } from "@cusp/sdk/buyer";
import { publicKeyOf, signDetached } from "@cusp/sdk/receipt-v1";
import { hasThinkingSwitch } from "@cusp/sdk/thinking";

export interface Answer {
  requestId: string;
  model: string | null;
  provider: string | null;
  tier: string | null;
  costMicro: string | null;
  receiptUrl: string | null;
  /** What the gateway said may still be spent (cusp-budget-left-micro, else the key's total cap header). */
  budgetLeftMicro: string | null;
}

export interface RunReport {
  example: string;
  gateway: string;
  model: string;
  capMicro: string;
  /** The agent's final answer. */
  answer: string | null;
  answers: (Answer & { receiptOk: boolean; failedChecks: string[] })[];
  spentMicro: string;
  /** What the key's own record says it spent: the gateway's figure, not ours. */
  keySpentMicro: string | null;
  /** The key refused a model it may not use, before anything was held. */
  refusal: { status: number; code: string; rule: unknown } | null;
  allReceiptsOk: boolean;
  withinCap: boolean;
}

export interface CuspRun {
  baseUrl: string;
  /** For chat-completions clients: `${baseUrl}/v1`. */
  openaiBaseUrl: string;
  key: string;
  model: string;
  capMicro: bigint;
  maxTokens: number;
  fetch: typeof fetch;
  answers: Answer[];
  spentMicro(): bigint;
  /** Check every receipt, revoke the run's key, print the report; `answer` is the agent's final answer. */
  finish(answer?: string | null): Promise<RunReport>;
}

const env = process.env;

/** The cheapest live model that can call tools, unless CUSP_MODEL names one. */
async function pickModel(baseUrl: string): Promise<string> {
  if (env.CUSP_MODEL) return env.CUSP_MODEL;
  const models = await new CuspBuyer({ baseUrl }).models();
  const live = models.filter((m) => m.endpoints > 0 && !m.community && m.id !== "cusp/auto" && m.supports?.tools);
  if (!live.length) throw new Error("no model that can call tools has a live provider right now; set CUSP_MODEL or try again in a minute");
  return live.sort((a, b) => Number(a.price.completion ?? 1e9) - Number(b.price.completion ?? 1e9))[0]!.id;
}

function walletSeed(): Uint8Array {
  const file = env.CUSP_WALLET?.replace(/^~(?=\/)/, env.HOME ?? "~") ?? join(tmpdir(), "cusp-example-wallet.json");
  if (!existsSync(file)) writeFileSync(file, JSON.stringify([...randomBytes(32)]), { mode: 0o600 });
  return Uint8Array.from(JSON.parse(readFileSync(file, "utf8")) as number[]).slice(0, 32);
}

const isChat = (url: string) => /\/v1\/chat\/completions$/.test(new URL(url).pathname);

export async function startRun(example: string): Promise<CuspRun> {
  const baseUrl = (env.CUSP_API_URL ?? CUSP_API_URL).replace(/\/+$/, "");
  const capMicro = BigInt(env.CUSP_CAP_MICRO ?? "20000");
  const maxTokens = Number(env.CUSP_MAX_TOKENS ?? "1024");
  const model = await pickModel(baseUrl);

  let key = env.CUSP_API_KEY ?? "";
  let owner: CuspApi | null = null;
  let prefix: string | null = null;
  if (!key) {
    const seed = walletSeed();
    const signed = await new CuspApi({ baseUrl }).signIn(publicKeyOf({ seed }), (m) => signDetached({ seed }, m));
    owner = signed.client;
    // Keys this example made in a run that did not finish are revoked first: each run's key lives only as long as it.
    for (const k of await owner.keys()) if (k.name === `${example}-example` && !k.revoked_at) await owner.revokeKey(k.prefix).catch(() => undefined);
    if (BigInt(signed.balance.creditsMicro) < capMicro) {
      await owner.claimFaucet().catch((e: Error) => console.error(`faucet: ${e.message}`));
    }
    const made = await owner.createKey(`${example}-example`, { total_cap_micro: capMicro.toString(), daily_cap_micro: capMicro.toString(), allowed_models: [model] });
    key = made.key;
    prefix = made.prefix;
    console.error(`[cusp] signed in as ${signed.account}; key ${prefix} may spend at most ${capMicro} micro-USDC, only on ${model}`);
  }

  const answers: Answer[] = [];
  const guard = budgetFetch({ baseUrl, capMicro, maxTokens, answers });


  const finish = async (answer: string | null = null): Promise<RunReport> => {
    const buyer = new CuspBuyer({ baseUrl, apiKey: key });
    const checked = [];
    let total = 0n;
    for (const a of answers) {
      const v = await buyer.verifyReceipt({ requestId: a.requestId });
      const cost = a.costMicro ?? (await buyer.generation(a.requestId).then((g) => String((g as { cost_micro?: string }).cost_micro ?? "0")).catch(() => "0"));
      total += BigInt(cost);
      checked.push({ ...a, costMicro: cost, receiptUrl: a.receiptUrl ?? `${baseUrl}/v1/generation?id=${a.requestId}`, receiptOk: v.receiptOk, failedChecks: v.failedChecks });
    }
    // The key's own rules, enforced by the gateway: a model the key may not use is refused before anything is held.
    let refusal: RunReport["refusal"] = null;
    if (prefix) {
      const other = (await new CuspBuyer({ baseUrl }).models()).find((m) => m.id !== model && m.id !== "cusp/auto" && !m.community)?.id;
      if (other) {
        try {
          await new CuspApi({ baseUrl, apiKey: key }).chat({ model: other, messages: [{ role: "user", content: "hi" }], max_tokens: 8 });
        } catch (e) {
          if (e instanceof CuspApiError) refusal = { status: e.status, code: e.code, rule: (e.body as { error?: { rule?: unknown } })?.error?.rule ?? null };
        }
      }
    }
    const acct = await new CuspApi({ baseUrl, apiKey: key }).account().catch(() => null);
    const keySpent = acct?.key?.spent_total_micro ?? null;
    if (owner && prefix) await owner.revokeKey(prefix).catch((e: Error) => console.error(`[cusp] could not revoke ${prefix}: ${e.message}`));
    const report: RunReport = {
      example,
      gateway: baseUrl,
      model,
      capMicro: capMicro.toString(),
      answer,
      answers: checked,
      spentMicro: total.toString(),
      keySpentMicro: keySpent,
      refusal,
      allReceiptsOk: checked.length > 0 && checked.every((a) => a.receiptOk),
      withinCap: BigInt(keySpent ?? total.toString()) <= capMicro,
    };
    console.error(`[cusp] ${checked.length} answer(s), receipts ${report.allReceiptsOk ? "all check out" : "NOT all ok"}, spent ${report.spentMicro} of ${capMicro} micro-USDC${refusal ? `; the key refused another model with ${refusal.code}` : ""}`);
    if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
    return report;
  };

  return { baseUrl, openaiBaseUrl: `${baseUrl}/v1`, key, model, capMicro, maxTokens, fetch: guard.fetch, answers, spentMicro: guard.spent, finish };
}

/**
 * The fetch every framework is given: refuses a chat once `capMicro` is spent, clamps max_tokens, turns Qwen3's
 * thinking off unless CUSP_THINKING=on, and records each answer from the gateway's headers. Other requests pass.
 */
export function budgetFetch(o: { baseUrl: string; capMicro: bigint; maxTokens: number; answers: Answer[]; base?: typeof fetch }): { fetch: typeof fetch; spent: () => bigint } {
  const base = o.base ?? globalThis.fetch;
  const { baseUrl, capMicro, maxTokens, answers } = o;
  let spent = 0n;
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!isChat(url) || (init?.method ?? "GET").toUpperCase() !== "POST") return base(input, init);
    if (spent >= capMicro) throw new Error(`CUSP budget reached: spent ${spent} of ${capMicro} micro-USDC`);
    let body = init?.body;
    if (typeof body === "string") {
      const j = JSON.parse(body) as Record<string, unknown>;
      const asked = (j.max_completion_tokens ?? j.max_tokens) as number | undefined;
      delete j.max_completion_tokens;
      j.max_tokens = Math.min(asked ?? maxTokens, maxTokens);
      if (env.CUSP_THINKING !== "on" && typeof j.model === "string" && hasThinkingSwitch(j.model) && j.reasoning === undefined && j.reasoning_effort === undefined) j.chat_template_kwargs = { enable_thinking: false };
      body = JSON.stringify(j);
    }
    const res = await base(input, { ...init, body });
    const h = res.headers;
    const requestId = h.get("cusp-request-id");
    if (requestId) {
      const cost = h.get("cusp-cost-micro");
      if (cost) spent += BigInt(cost);
      const a: Answer = { requestId, model: h.get("cusp-model"), provider: h.get("cusp-provider"), tier: h.get("cusp-tier"), costMicro: cost, receiptUrl: h.get("cusp-receipt-url") ?? `${baseUrl}/v1/generation?id=${requestId}`, budgetLeftMicro: h.get("cusp-budget-left-micro") ?? h.get("cusp-key-total-left-micro") };
      answers.push(a);
      console.error(`[cusp] ${a.requestId} ${a.model} via ${a.provider?.slice(0, 8)}… cost ${a.costMicro ?? "?"} micro-USDC, left ${a.budgetLeftMicro ?? "?"}`);
    }
    return res;
  }) as typeof fetch;
  return { fetch: f, spent: () => spent };
}

/** A tool every example gives its agent: CUSP's live models and prices, read from the public directory. */
export async function liveModels(baseUrl: string): Promise<string> {
  const models = await new CuspBuyer({ baseUrl }).models();
  return JSON.stringify(
    models.filter((m) => m.endpoints > 0 && m.id !== "cusp/auto").map((m) => ({ id: m.id, providersOnline: m.endpoints, usdcPer1MInput: m.price.prompt, usdcPer1MOutput: m.price.completion, tiers: m.tiers })),
  );
}

export const QUESTION = "Use the cusp_live_models tool, then answer in one sentence: which model on CUSP has the lowest output price right now, and what is that price in USDC per 1M tokens?";

/**
 * Run one example: start the run, let the framework work, then always finish it (receipts checked, the run's key
 * revoked), even when the framework failed. Exits non-zero unless every answer's receipt checked out within the cap.
 */
export async function runExample(example: string, work: (cusp: CuspRun) => Promise<string | null | undefined>): Promise<never> {
  const cusp = await startRun(example);
  let failed: unknown = null;
  let answer: string | null = null;
  try {
    answer = (await work(cusp)) ?? null;
    if (!process.argv.includes("--json")) console.log(answer ?? "(no final answer)");
  } catch (e) {
    failed = e;
    console.error(`[cusp] ${example} failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const r = await cusp.finish(answer);
  process.exit(!failed && r.allReceiptsOk && r.withinCap ? 0 : 1);
}
