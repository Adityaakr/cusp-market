/** Community models (docs/spec.md section 10, "Community models"): who may take a name, what is listed, and that routing never picks one. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "node:test";

import type { NodeModel } from "@cusp/sdk/node-protocol";

import { claim, communityModel, communityView, DEADLINE_MS, deadlineMs, LISTED_FOR_MS, listCommunity, MAX_PER_PROVIDER, namedCommunity, nameProblem, publishProblem } from "../src/catalog/community";
import { CATALOG, findModel } from "../src/catalog/models";
import { prepareChat } from "../src/chat/prepare";
import { cleanNodeInfo } from "../src/node/untrusted";
import { askedModels, maxOutputOf, planModels } from "../src/routing/models";
import type { Endpoint } from "../src/routing/route";

/** D1 over in-memory SQLite with every migration applied; `batch` is one transaction, as on D1. */
function d1(): D1Database {
  const db = new DatabaseSync(":memory:");
  const dir = join(import.meta.dirname, "../migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
  const prepare = (sql: string) => {
    let args: never[] = [];
    const s = {
      bind: (...a: unknown[]) => ((args = a as never[]), s),
      first: async () => db.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...args) }),
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    };
    return s;
  };
  const batch = async (xs: { run: () => Promise<unknown> }[]) => {
    db.exec("BEGIN");
    const out = [];
    for (const x of xs) out.push(await x.run());
    db.exec("COMMIT");
    return out;
  };
  return { prepare, batch } as unknown as D1Database;
}

const FILE = "ab".repeat(32);
const [ADA, BOB] = ["Ada111", "Bob111"];
const model = (over: Partial<NodeModel> = {}): NodeModel => ({
  id: "ada/my-27b",
  manifestRoot: FILE,
  quantization: "Q4_K_M",
  kvCacheDtype: null,
  contextLength: 8192,
  maxOutput: 4096,
  supports: { tools: false, json: false, reasoning: false, logprobs: false },
  community: { name: "My 27B", base: "Qwen/Qwen3.5-27B", architecture: "qwen3", format: "gguf", file: "my-27b.gguf", sizeBytes: 15_700_000_000, measured: { tps: 4.2, ttftMs: 2400, memMiB: 15_800, at: 1 } },
  ...over,
});
const offer = (root: string) => ({ priceIn: "50000", priceOut: "200000", priceCached: "50000", version: 1, manifestRoot: root });

let db: D1Database;
const onChain = (provider: string, roots: string[], status = "registered") =>
  db.prepare("INSERT OR REPLACE INTO chain_providers (provider, name, status, stake_micro, signers, offers, synced_at) VALUES (?, ?, ?, '1', '[]', ?, 1)").bind(provider, `${provider} box`, status, JSON.stringify(Object.fromEntries(roots.map((r) => [`root:${r}`, offer(r)])))).run();
beforeEach(() => (db = d1()));

test("the first provider to publish under a handle keeps it; others are told so", async () => {
  assert.equal(await claim(db, ADA, model()), null);
  assert.equal(await claim(db, ADA, model()), null, "announcing it again changes nothing");
  assert.match((await claim(db, BOB, model())) ?? "", /belongs to another provider/);
  assert.match((await claim(db, BOB, model({ id: "ada/other" }))) ?? "", /belongs to another provider/);
  assert.equal(await claim(db, BOB, model({ id: "bob/my-27b" })), null, "the same file under another provider's own name");
  assert.match((await nameProblem(db, "ada/anything", BOB)) ?? "", /belongs to another provider/);
  assert.equal(await nameProblem(db, "ada/anything", ADA), null);
});

test("publishing the same file under a new name renames it; a refused rename keeps the old name", async () => {
  await claim(db, ADA, model());
  await claim(db, BOB, model({ id: "bob/x" }));
  assert.match((await claim(db, ADA, model({ id: "bob/stolen" }))) ?? "", /belongs to another/);
  assert.equal((await namedCommunity(db, ["ada/my-27b"], () => false)).size, 1);
  assert.equal(await claim(db, ADA, model({ id: "ada/renamed" })), null);
  assert.deepEqual([...(await namedCommunity(db, ["ada/my-27b", "ADA/Renamed "], () => false)).keys()], ["ada/renamed"]);
});

test("catalogue names, lab names and catalogue files cannot be published, and one provider cannot fill the list", async () => {
  for (const id of ["qwen/mine", "cusp/auto", "openai/gpt", "no-slash", "ada/UPPER"]) assert.ok(publishProblem({ id, manifestRoot: FILE }), id);
  for (const m of CATALOG) assert.ok(publishProblem({ id: `${m.id.split("/")[0]}/x`, manifestRoot: FILE }), m.id);
  assert.match(publishProblem({ id: "ada/x", manifestRoot: CATALOG[0]!.manifests[0]!.root }) ?? "", /catalogue/);
  for (let i = 0; i < MAX_PER_PROVIDER; i++) assert.equal(await claim(db, ADA, model({ id: `ada/m${i}`, manifestRoot: i.toString(16).padStart(64, "0") })), null);
  assert.match((await claim(db, ADA, model({ id: "ada/one-more" }))) ?? "", /at most 32/);
});

test("a model is listed only while its provider's wallet offers that very file, is in good standing and was here this week", async () => {
  await claim(db, ADA, model(), 1_000);
  assert.deepEqual(await listCommunity(db, 2_000), [], "no offer yet");
  await onChain(ADA, ["cd".repeat(32)]);
  assert.deepEqual(await listCommunity(db, 2_000), [], "an offer for another file");
  await onChain(ADA, [FILE]);
  const [r] = await listCommunity(db, 2_000);
  assert.deepEqual([r!.id, r!.provider_name], ["ada/my-27b", "Ada111 box"]);
  assert.deepEqual(await listCommunity(db, 2_000 + LISTED_FOR_MS), [], "gone for a week");
  await onChain(ADA, [FILE], "suspended");
  assert.deepEqual(await listCommunity(db, 2_000), []);

  await onChain(ADA, [FILE]);
  const v = communityView(r!, null);
  assert.deepEqual([v.community, v.fingerprint, v.base, v.creator.handle], [true, FILE, "Qwen/Qwen3.5-27B", "ada"]);
  assert.deepEqual(v.speed, { ttft_p50_ms: 2400, tps_p50: 4.2, label: "Slow", source: "measured" });
  assert.deepEqual(communityView(r!, { tps: 12.34, ttftMs: 900 }).speed, { ttft_p50_ms: 900, tps_p50: 12.3, label: "Steady", source: "live" }, "real traffic replaces the benchmark");
});

const ep = (id: string): Endpoint => ({ provider: ADA, signer: `S-${id}`, name: id, operator: "independent", model: id, manifestRoot: FILE, quantization: "Q4_K_M", contextLength: 8192, maxOutput: 4096, supports: { tools: true, json: true, reasoning: false }, price: { priceIn: 1n, priceOut: 1n, priceCached: 1n }, offerVersion: 1, status: "active", tier: "signed", scoreBps: 10_000, capacity: 1, inflight: 0, ttftP50Ms: 1, tpsP50: 1000 });
async function plan(body: Record<string, unknown>, live: string[]) {
  await claim(db, ADA, model());
  const named = await namedCommunity(db, [body.model, ...((body.models as string[]) ?? [])], (id) => !!findModel(id));
  const find = (id: string) => findModel(id) ?? named.get(id);
  const catalog = [...CATALOG, ...named.values()];
  const raw = { messages: [{ role: "user", content: "hi" }], ...body };
  const asked = askedModels(raw, find);
  const prep = prepareChat(raw, find(asked.asked[0]!) ?? CATALOG[0]!, 7, maxOutputOf(asked.asked, catalog));
  return planModels({ asked, prep, endpoints: live.map(ep), fees: { feeBps: 200, devShareBps: 100, royaltyBps: 0 }, catalog }).choices.map((c) => c.model.id);
}

test("a community model answers only a buyer who names it, and nothing stands in for it", async () => {
  const live = ["ada/my-27b", "qwen/qwen3-8b"];
  assert.deepEqual(await plan({ model: "ada/my-27b" }, live), ["ada/my-27b"]);
  assert.deepEqual(await plan({ model: "ada/my-27b" }, ["qwen/qwen3-8b"]), [], "its node is away");
  assert.deepEqual(await plan({ model: "ada/my-27b", models: ["qwen/qwen3-8b"] }, ["qwen/qwen3-8b"]), ["qwen/qwen3-8b"], "unless the buyer names the substitute");
  assert.deepEqual(await plan({ model: "cusp/auto" }, live), ["qwen/qwen3-8b"], "the cheapest and best scored, and still not auto's to pick");
  assert.deepEqual(await plan({ model: "qwen/qwen3-8b" }, ["ada/my-27b"]), []);
  assert.deepEqual(await plan({ model: "qwen/qwen3-8b", models: ["ada/my-27b"] }, ["ada/my-27b"]), ["ada/my-27b"]);
});

test("a slow model gets the time its speed needs, never past the hold on the buyer's money", () => {
  const live = { tpsP50: null, ttftP50Ms: null };
  const m = (tps: number | null) => ({ community: { tps, ttftMs: 2_000 } });
  assert.equal(deadlineMs({}, live, 100_000), DEADLINE_MS, "catalogue models keep theirs");
  assert.equal(deadlineMs(m(100), live, 512), DEADLINE_MS);
  assert.equal(deadlineMs(m(4), live, 1024), 120_000 + 2 * (2_000 + 256_000));
  assert.equal(deadlineMs(m(0.5), live, 4096), 14 * 60_000);
  assert.equal(deadlineMs(m(4), { tpsP50: 100, ttftP50Ms: 100 }, 1024), DEADLINE_MS, "live speed replaces the benchmark");
});

test("what a node says about its model is cut to size, and no path leaves the provider's disk", () => {
  const hostile = model({ community: { name: "x".repeat(500), base: 7, architecture: null, format: "exe", file: "/Users/ada/secret/m.gguf", sizeBytes: -1, measured: { tps: "fast", ttftMs: 1, memMiB: 1, at: 1 } } as never });
  const [m] = cleanNodeInfo({ version: "0", engine: "ollama", models: [hostile], capacity: 1 } as never).models;
  assert.deepEqual([m!.community!.name.length <= 80, m!.community!.base, m!.community!.format, m!.community!.file, m!.community!.sizeBytes, m!.community!.measured], [true, null, "gguf", "m.gguf", null, null]);
  assert.equal(cleanNodeInfo({ version: "0", engine: "ollama", models: Array.from({ length: 20 }, (_, i) => model({ id: `ada/m${i}` })), capacity: 1 } as never).models.length, 8);
  assert.equal(communityModel({ id: "a/b", name: "b", handle: "a", context_length: 512, max_output: 512, supports: "broken", measured_tps: null, measured_ttft_ms: null } as never).defaultMaxTokens, 256);
});
