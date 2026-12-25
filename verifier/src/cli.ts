#!/usr/bin/env -S npx tsx
/**
 * cusp-verifier: the always-on verifier process and one-shot commands.
 *
 *   cusp-verifier run       --api URL --keys FILE --verifier-key FILE --reference ROOT=URL@MODEL [...] [--db FILE]
 *                           [--canaries-per-hour 4] [--verdict-minutes 15] [--models qwen/qwen3-8b,...]
 *                           [--difr URL --difr-secret FILE]   Token-DiFR re-scoring of a secret 2% sample
 *                           [--attestor-key FILE [--rpc URL]]  anchor each day's score root and post its leaves
 *   cusp-verifier admission --api URL --keys FILE --reference ROOT=URL@MODEL --model ID --provider PUBKEY [--db FILE]
 *   cusp-verifier canary    --api URL --keys FILE --reference ROOT=URL@MODEL --model ID --provider PUBKEY [--n 1]
 *   cusp-verifier verdicts  [--db FILE] --api URL --model ID
 *   cusp-verifier score     [--db FILE] [--epoch N] [--out FILE]   the day's score leaves, root and proofs
 *   cusp-verifier claim-check --repo OWNER/NAME --manifest ROOT [--max-royalty-bps 1000]   cusp.json -> evidence + hash
 *   cusp-verifier usage     [--db FILE] [--epoch N] [--exclude FILE] [--out FILE]   the day's usage root (fund_dev_vaults)
 *   cusp-verifier difr-calibrate --scorer URL --manifest ROOT --quantization bf16|fp8|int8|awq --engine vllm --engine-version V --gpu-class C
 *                           --honest URL@MODEL [--challenger NAME=URL@MODEL ...] [--n 400] [--db FILE] [--out FILE]
 *                           or --honest-items FILE [--challenger NAME=items:FILE ...]   items from difr-collect
 *   cusp-verifier anchor-scores --keypair FILE [--epoch E] [--rpc URL] [--uri U] [--leaf-file OUT] [--no-post]
 *                           anchor the day's score root (attestor) and post_score every leaf; devnet by default
 *   cusp-verifier fund-dev-vaults --operator-key FILE --usage FILE [--rpc URL] [--uri U]
 *                           operator: anchor a usage report's root and fund each model's developer vault
 *   cusp-verifier parity-recheck --api URL --verifier-key FILE --provider PUBKEY --from ISO --to ISO [--account ID]
 *                           recount, with today's code, the answers a provider served in a window (an old admission's
 *                           canaries, say) from the feed; read-only, it posts nothing
 *   cusp-verifier difr-collect --deployment URL@MODEL --manifest ROOT --n N --out FILE [--temperatures 0,0.7]
 *                           [--seedless] [--max-tokens 128]   one deployment at a time (one model process per machine)
 *
 * --keys is a JSON array of ordinary API keys (`cusp_sk_...`) of the verifier's buyer accounts. --verifier-key is a
 * Solana keypair JSON (only the first 32 bytes, the seed, are used) for the signed `/v1/verifier/*` routes; without
 * it the verifier still buys canaries but cannot read the feed or post reports. Devnet only: the verifier never
 * signs a transaction here.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { seedFromSecretKey } from "@cusp/sdk/receipt-v1";

import { GatewayClient, ReferenceEngine } from "./api/client";
import { endpointsFromApi } from "./api/directory";
import { runAdmission } from "./admission/suite";
import { cachedReference } from "./canary/runner";
import { dayEpoch } from "./leaves";
import { ModelRegistry, readCatalogue } from "./models";
import { recount } from "./recount/recount";
import { Store } from "./store";
import { Verifier, type EndpointInfo } from "./verifier";
import { cryptoRandom } from "./canary/prompts";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";

import { anchorScores, scoreLeafFile } from "./chain/anchor";
import { fundFromUsage } from "./chain/fund";
import { pdas } from "./chain/program";
import { calibrateClass, calibrateFromItems, collect, type Deployment } from "./difr/calibrate";
import { HttpDifrScorer, type ScoreItem } from "./difr/scorer";
import { checkClaim } from "./claims/claim";
import { HubClient } from "@cusp/gateway/src/registry/hub";
import { deploymentKey } from "./difr/stats";

type Flags = Record<string, string[]>;

function parse(argv: string[]): { cmd: string; f: Flags } {
  const f: Flags = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) continue;
    const k = a.slice(2);
    const v = argv[i + 1] && !argv[i + 1]!.startsWith("--") ? argv[++i]! : "true";
    (f[k] ??= []).push(v);
  }
  return { cmd: argv[0] ?? "help", f };
}

const one = (f: Flags, k: string, d?: string) => f[k]?.[0] ?? d;
const need = (f: Flags, k: string) => {
  const v = one(f, k);
  if (!v) throw new Error(`--${k} is required`);
  return v;
};

/** Catalogue manifests listed per CUSP model id, from the api's /v1/models (each model's `cusp.manifests`). */
async function listedFromApi(gw: GatewayClient): Promise<(model: string) => string[]> {
  const m = await gw.getJson<{ data: { id: string; cusp?: { manifests?: { root: string }[] } }[] }>("/v1/models");
  const map = new Map(m.data.map((x) => [x.id, (x.cusp?.manifests ?? []).map((y) => y.root)]));
  return (model) => map.get(model) ?? [];
}

async function setup(f: Flags) {
  const db = one(f, "db", join(homedir(), ".cusp", "verifier", "verifier.sqlite"))!;
  if (db !== ":memory:") (await import("node:fs")).mkdirSync(join(db, ".."), { recursive: true });
  const store = new Store(db);
  const vk = one(f, "verifier-key");
  const gateway = new GatewayClient(need(f, "api"), vk ? seedFromSecretKey(JSON.parse(readFileSync(vk, "utf8")) as number[]) : undefined);
  const keys = JSON.parse(readFileSync(need(f, "keys"), "utf8")) as string[];
  const engines: Record<string, ReferenceEngine> = {};
  for (const r of f.reference ?? []) {
    const m = /^([0-9a-f]{64})=(.+)@([^@]+)$/.exec(r);
    if (!m) throw new Error(`--reference ${r}: expected <manifestRoot>=<url>@<engine model name>`);
    engines[m[1]!] = new ReferenceEngine(m[2]!, m[3]!);
  }
  const registry = new ModelRegistry(readCatalogue(one(f, "catalogue")), one(f, "tokenizer-cache", join(homedir(), ".cache", "cusp", "tokenizers"))!);
  const listed = await listedFromApi(gateway);
  const difrUrl = one(f, "difr");
  const difr = difrUrl ? { scorer: new HttpDifrScorer(difrUrl), master: Uint8Array.from(Buffer.from(readFileSync(need(f, "difr-secret"), "utf8").trim(), "hex")) } : undefined;
  if (difr && difr.master.length !== 32) throw new Error("--difr-secret must hold 32 bytes as hex");
  const v = new Verifier({ gateway, keys, store, reference: cachedReference(store, engines), tokenizer: (root) => registry.tokenizer(root), listedManifests: listed, difr });
  return { v, gateway, keys, store, engines, listed, registry };
}

async function endpointsFor(gw: GatewayClient, models: string[]): Promise<EndpointInfo[]> {
  return (await Promise.all(models.map((m) => endpointsFromApi(gw, m).catch(() => [])))).flat();
}

/**
 * Token parity, as admission judges it (at most 10% of answers over), on answers already served: the feed still holds
 * a request's body for 7 days. Prints each request and the verdict; changes nothing.
 */
async function cmdParityRecheck(f: Flags) {
  const gateway = new GatewayClient(need(f, "api"), seedFromSecretKey(JSON.parse(readFileSync(need(f, "verifier-key"), "utf8")) as number[]));
  const provider = need(f, "provider");
  const [from, to] = [Date.parse(need(f, "from")), Date.parse(need(f, "to"))];
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error("--from and --to must be ISO times");
  const account = one(f, "account");
  const buyer = account ? createHash("sha256").update(account).digest("hex") : null;
  const registry = new ModelRegistry(readCatalogue(one(f, "catalogue")), one(f, "tokenizer-cache", join(homedir(), ".cache", "cusp", "tokenizers"))!);
  let after = "0";
  let over = 0;
  let counted = 0;
  for (;;) {
    const page = await gateway.feed(after, 200);
    for (const rec of page.records) {
      if (rec.provider !== provider || rec.ts < from || rec.ts > to || (buyer && rec.buyer !== buyer)) continue;
      if (rec.status !== "ok" || !rec.receipt || !rec.response) {
        console.log(`${rec.requestId} ${new Date(rec.ts).toISOString()} ${rec.status}: not recountable`);
        continue;
      }
      const tok = registry.tokenizer(rec.manifestRoot);
      if (!tok) throw new Error(`no pinned tokenizer for manifest ${rec.manifestRoot}`);
      const r = rec.receipt.receipt;
      const rc = recount(await tok, { requestId: rec.requestId, request: { messages: rec.request.messages, tools: rec.request.tools }, response: rec.response, reported: { prompt: r.promptTokens, completion: r.completionTokens, cached: r.cachedTokens }, billedMicro: BigInt(rec.billedMicro), offer: rec.offer });
      if (!rc.recountable) {
        console.log(`${rec.requestId} ${new Date(rec.ts).toISOString()} not recountable: ${rc.reason}`);
        continue;
      }
      counted++;
      if (!rc.usageOk) over++;
      console.log(`${rec.requestId} ${new Date(rec.ts).toISOString()} reported ${r.promptTokens}+${r.completionTokens}, recounted ${rc.counted.prompt}+${rc.counted.completion}: ${rc.usageOk ? "within the allowance" : "OVER"}`);
    }
    if (!page.records.length || page.records[page.records.length - 1]!.ts > to) break;
    after = page.next;
  }
  const ok = counted > 0 && over <= Math.floor(counted * 0.1);
  console.log(`token parity: ${over} of ${counted} answers billed beyond the pinned-tokenizer recount: ${ok ? "pass" : counted ? "fail" : "nothing to recount"}`);
}

async function cmdRun(f: Flags) {
  const { v, gateway, keys, store, engines, listed } = await setup(f);
  const models = (one(f, "models") ?? "").split(",").filter(Boolean);
  const perHour = Number(one(f, "canaries-per-hour", "4"));
  const verdictMs = Number(one(f, "verdict-minutes", "15")) * 60_000;
  const log = (s: string) => console.log(`${new Date().toISOString()} ${s}`);
  const attestorFile = one(f, "attestor-key");
  const attestor = attestorFile ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(attestorFile, "utf8")) as number[])) : null;
  const chain = attestor ? new Connection(one(f, "rpc", "https://api.devnet.solana.com")!, "confirmed") : null;
  if (!models.length) {
    const all = await gateway.getJson<{ data: { id: string; cusp?: { community?: boolean } }[] }>("/v1/models");
    // A community model has no reference build to compare with, so it gets no admission run and no canaries.
    models.push(...all.data.filter((m) => !m.cusp?.community).map((m) => m.id));
  }
  let lastVerdict = 0;
  for (;;) {
    const eps = (await endpointsFor(gateway, models)).filter((e) => e.connected && engines[e.manifestRoot]);
    for (const e of eps) {
      const k = `admission:${e.provider}:${e.manifestRoot}`;
      const last = Number(store.get(k) ?? 0);
      if (Date.now() - last > 24 * 3_600_000 && e.status !== "active") {
        const a = await runAdmission(v, gateway, keys, e, listed(e.model), { referenceChat: (b) => engines[e.manifestRoot]!.chat(b) }).catch((err) => (log(`admission ${e.provider} failed to run: ${err}`), null));
        if (a) log(`admission ${e.provider} ${e.model}: ${a.passed ? "passed" : `failed (${a.checks.filter((c) => !c.ok).map((c) => c.name).join(", ")})`}`);
        store.set(k, String(Date.now()));
      }
      // Poisson arrivals: each minute an endpoint gets a canary with probability perHour/60 (x10 when suspect).
      const suspect = store.get(`suspect:${e.provider}:${e.manifestRoot}`) === "1";
      if (cryptoRandom() < (perHour * (suspect ? 10 : 1)) / 60) await v.canary(e).catch((err) => log(`canary ${e.provider}: ${err}`));
    }
    try {
      const n = await v.ingestFeed();
      if (n) log(`feed: ${n} records`);
    } catch (e) {
      if (!/HTTP 404/.test(String(e))) log(`feed: ${e}`);
    }
    if (Date.now() - lastVerdict > verdictMs) {
      for (const e of eps) {
        const d = v.verdict(e);
        store.set(`suspect:${e.provider}:${e.manifestRoot}`, d.band.verdict === "suspect" ? "1" : "0");
        log(`verdict ${e.provider} ${e.model}: ${d.tier}${d.flags.length ? ` [${d.flags.join(", ")}]` : ""} canaries ${d.band.passes}/${d.band.n}`);
      }
      lastVerdict = Date.now();
      v.queueSampleDisclosures();
      const yesterday = dayEpoch(Date.now()) - 1;
      if (store.get("score.last") !== String(yesterday)) {
        const day = v.scoreDay(yesterday);
        if (day.leaves.length) log(`score epoch ${yesterday}: ${day.leaves.length} leaves, root ${day.root}`);
        store.set("score.last", String(yesterday));
      }
      // On chain: retried every verdict pass until it lands (anchorScores is idempotent).
      if (attestor && store.get("anchor.last") !== String(yesterday)) {
        const day = v.scoreDay(yesterday);
        if (!day.leaves.length) store.set("anchor.last", String(yesterday));
        else
          await anchorScores(chain!, attestor, day, { uri: `cusp:scores:${yesterday}` })
            .then((r) => (log(`anchored score epoch ${yesterday}: ${r.posted.length} leaves posted, ${r.skipped.length} already current`), store.set("anchor.last", String(yesterday))))
            .catch((e) => log(`anchor epoch ${yesterday}: ${e}`));
      }
      await v.flush().then((n) => n && log(`posted ${n} reports`)).catch((e) => !/HTTP 404/.test(String(e)) && log(`reports: ${e}`));
    }
    await new Promise((r) => setTimeout(r, 60_000));
  }
}

async function oneEndpoint(f: Flags, gateway: GatewayClient): Promise<EndpointInfo> {
  const model = need(f, "model");
  const provider = need(f, "provider");
  const e = (await endpointsFromApi(gateway, model)).find((x) => x.provider === provider);
  if (!e) throw new Error(`no endpoint of ${provider} for ${model}`);
  return e;
}

async function main() {
  const { cmd, f } = parse(process.argv.slice(2));
  if (cmd === "run") return cmdRun(f);
  if (cmd === "admission") {
    const { v, gateway, keys, engines, listed } = await setup(f);
    const e = await oneEndpoint(f, gateway);
    const a = await runAdmission(v, gateway, keys, e, listed(e.model), { referenceChat: engines[e.manifestRoot] ? (b) => engines[e.manifestRoot]!.chat(b) : undefined });
    console.log(JSON.stringify({ passed: a.passed, checks: a.checks, throughput: a.throughput }, null, 2));
    await v.flush().catch(() => undefined);
    return;
  }
  if (cmd === "canary") {
    const { v, gateway } = await setup(f);
    const e = await oneEndpoint(f, gateway);
    for (let i = 0; i < Number(one(f, "n", "1")); i++) {
      const r = await v.canary(e);
      console.log(`${r.row.requestId} ${r.row.pass ? "pass" : "FAIL"} prefix ${r.row.prefixShare?.toFixed(3) ?? "-"} ${r.row.checks.filter((c) => !c.ok).map((c) => c.name).join(", ")}`);
    }
    return;
  }
  if (cmd === "parity-recheck") return cmdParityRecheck(f);
  if (cmd === "verdicts") {
    const { v, gateway } = await setup(f);
    for (const e of await endpointsFromApi(gateway, need(f, "model"))) {
      const d = v.verdict(e);
      console.log(`${e.provider} ${d.tier} [${d.flags.join(", ")}] canaries ${d.band.passes}/${d.band.n} recounted ${d.usage.recounted}`);
    }
    return;
  }
  if (cmd === "claim-check") {
    const registry = new ModelRegistry(readCatalogue(one(f, "catalogue")), one(f, "tokenizer-cache", join(homedir(), ".cache", "cusp", "tokenizers"))!);
    const root = need(f, "manifest");
    const manifest = registry.manifest(root);
    if (!manifest) throw new Error(`manifest ${root} is not in the catalogue`);
    const r = await checkClaim(new HubClient(fetch, "https://huggingface.co", process.env.HF_TOKEN), { manifestRoot: root, hfRepo: need(f, "repo") }, manifest, { maxRoyaltyBps: Number(one(f, "max-royalty-bps", "1000")) });
    console.log(JSON.stringify(r, null, 2));
    if (!r.ok) process.exit(1);
    return;
  }
  if (cmd === "usage") {
    const store = new Store(one(f, "db", join(homedir(), ".cusp", "verifier", "verifier.sqlite")));
    const epoch = Number(one(f, "epoch", String(dayEpoch(Date.now()) - 1)));
    const exclude = new Set(one(f, "exclude") ? (JSON.parse(readFileSync(one(f, "exclude")!, "utf8")) as string[]) : []);
    const v = new Verifier({ gateway: new GatewayClient("http://unused.invalid"), keys: [], store, reference: {} as never, tokenizer: () => undefined, listedManifests: () => [] });
    const day = v.usageDay(epoch, exclude);
    const text = JSON.stringify(day, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);
    const file = one(f, "out");
    if (file) writeFileSync(file, text);
    else console.log(text);
    return;
  }
  if (cmd === "difr-calibrate") {
    const root = need(f, "manifest");
    const key = deploymentKey(root, need(f, "quantization"), need(f, "engine"), need(f, "engine-version"), need(f, "gpu-class"));
    const itemsFile = one(f, "honest-items");
    const readItems = (file: string) => JSON.parse(readFileSync(file, "utf8")) as ScoreItem[];
    const run = itemsFile
      ? await calibrateFromItems({
          key,
          honest: readItems(itemsFile),
          challengers: (f.challenger ?? []).map((c) => {
            const [name, rest] = [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1)];
            if (!rest.startsWith("items:")) throw new Error(`with --honest-items, challengers are NAME=items:FILE, got ${c}`);
            return { name, items: readItems(rest.slice("items:".length)) };
          }),
          scorer: new HttpDifrScorer(need(f, "scorer"), 600_000),
          log: (s) => console.log(s),
        })
      : await calibrateLive();
    const store = new Store(one(f, "db", join(homedir(), ".cusp", "verifier", "verifier.sqlite")));
    store.putCalibration(run.calibration);
    const file = one(f, "out");
    if (file) writeFileSync(file, JSON.stringify(run, null, 2));
    console.log(JSON.stringify({ key, mu: run.calibration.mu, tau2: run.calibration.tau2, holdout: run.holdout, challengers: run.challengers.map((c) => ({ name: c.name, verdict: c.decision.verdict, z: c.decision.z })) }, null, 2));
    return;
  }
  async function calibrateLive() {
    const root = need(f, "manifest");
    const key = deploymentKey(root, need(f, "quantization"), need(f, "engine"), need(f, "engine-version"), need(f, "gpu-class"));
    const registry = new ModelRegistry(readCatalogue(one(f, "catalogue")), one(f, "tokenizer-cache", join(homedir(), ".cache", "cusp", "tokenizers"))!);
    const tok = await registry.tokenizer(root);
    if (!tok) throw new Error(`no pinned tokenizer for ${root}`);
    const dep = (s: string, name: string): Deployment => {
      const m = /^(.+)@([^@]+)$/.exec(s);
      if (!m) throw new Error(`expected URL@MODEL, got ${s}`);
      return { name, url: m[1]!, engineModel: m[2]! };
    };
    return calibrateClass({
      key,
      honest: dep(need(f, "honest"), "honest"),
      challengers: (f.challenger ?? []).map((c) => {
        const [name, rest] = [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1)];
        return dep(rest, name);
      }),
      scorer: new HttpDifrScorer(need(f, "scorer")),
      tok,
      n: Number(one(f, "n", "400")),
      log: (s) => console.log(s),
    });
  }
  if (cmd === "difr-collect") {
    const m = /^(.+)@([^@]+)$/.exec(need(f, "deployment"));
    if (!m) throw new Error("expected --deployment URL@MODEL");
    const root = need(f, "manifest");
    const registry = new ModelRegistry(readCatalogue(one(f, "catalogue")), one(f, "tokenizer-cache", join(homedir(), ".cache", "cusp", "tokenizers"))!);
    const tok = await registry.tokenizer(root);
    if (!tok) throw new Error(`no pinned tokenizer for ${root}`);
    const items = await collect({ name: m[2]!, url: m[1]!, engineModel: m[2]! }, tok, {
      n: Number(need(f, "n")),
      maxTokens: Number(one(f, "max-tokens", "128")),
      temperatures: one(f, "temperatures") ? one(f, "temperatures")!.split(",").map(Number) : undefined,
      seeded: !("seedless" in f),
      log: (s) => console.log(s),
    });
    writeFileSync(need(f, "out"), JSON.stringify(items));
    console.log(`${items.length} items, ${items.reduce((a, x) => a + x.output_token_ids.length, 0)} output tokens -> ${need(f, "out")}`);
    return;
  }
  if (cmd === "anchor-scores") {
    const store = new Store(one(f, "db", join(homedir(), ".cusp", "verifier", "verifier.sqlite")));
    const epoch = Number(one(f, "epoch", String(dayEpoch(Date.now()) - 1)));
    const v = new Verifier({ gateway: new GatewayClient("http://unused.invalid"), keys: [], store, reference: { output: () => Promise.reject(new Error("unused")) } as never, tokenizer: () => undefined, listedManifests: () => [] });
    const day = v.scoreDay(epoch);
    if (!day.leaves.length) throw new Error(`no outcomes in the window ending at epoch ${epoch}`);
    const file = scoreLeafFile(day);
    const leafFile = one(f, "leaf-file");
    if (leafFile) writeFileSync(leafFile, file.text);
    const rpc = one(f, "rpc", "https://api.devnet.solana.com")!;
    const attestor = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(need(f, "keypair"), "utf8")) as number[]));
    const result = await anchorScores(new Connection(rpc, "confirmed"), attestor, day, { uri: one(f, "uri", `cusp:scores:${epoch}`)!, post: !("no-post" in f), log: (s) => console.log(s) });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (cmd === "fund-dev-vaults") {
    const usage = JSON.parse(readFileSync(need(f, "usage"), "utf8")) as Parameters<typeof fundFromUsage>[2];
    const c = new Connection(one(f, "rpc", "https://api.devnet.solana.com")!, "confirmed");
    const cfg = await c.getAccountInfo(pdas.config(), "confirmed");
    if (!cfg) throw new Error("program config not found on this cluster");
    // Config: discriminator, then admin, pending admin, operator, 3 attestors, claim verifier, pauser, usdc_mint.
    const usdcMint = new PublicKey(cfg.data.subarray(8 + 32 * 8, 8 + 32 * 9));
    const operator = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(need(f, "operator-key"), "utf8")) as number[]));
    const r = await fundFromUsage(c, operator, usage, { uri: one(f, "uri", `cusp:usage:${usage.epoch}`)!, usdcMint, log: (s) => console.log(s) });
    console.log(JSON.stringify(r, null, 2));
    return;
  }
  if (cmd === "score") {
    const store = new Store(one(f, "db", join(homedir(), ".cusp", "verifier", "verifier.sqlite")));
    const epoch = Number(one(f, "epoch", String(dayEpoch(Date.now()) - 1)));
    const v = new Verifier({ gateway: new GatewayClient("http://unused.invalid"), keys: [], store, reference: { output: () => Promise.reject(new Error("unused")) } as never, tokenizer: () => undefined, listedManifests: () => [] });
    const day = v.scoreDay(epoch);
    if (!day.leaves.length) throw new Error(`no outcomes in the window ending at epoch ${epoch}`);
    const out = { epoch, root: day.root, count: day.leaves.length, leaves: day.leaves.map((l) => ({ ...l.leaf, gate: l.gate, bytes: l.bytes, hash: l.hash, proof: l.proof })) };
    const file = one(f, "out");
    if (file) writeFileSync(file, JSON.stringify(out, null, 2));
    else console.log(JSON.stringify(out, null, 2));
    return;
  }
  console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 21).join("\n"));
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
