import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Keypair } from "@cusp/sdk";

import { parseClaim } from "../src/registry/claim";
import { buildManifest, earliestCommitWithWeights, gitBlobId, HubClient, type Fetch } from "../src/registry/hub";
import { classifyLicence, merkleProof, merkleRoot, quantFromGguf, quantFromHub, verifyMerkleProof, type ModelManifest } from "../src/registry/manifest";

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

// ---------------------------------------------------------------- an in-memory Hub in the real API's shapes

interface FakeFile {
  path: string;
  bytes?: Uint8Array; // small, non-LFS
  lfs?: { sha256: string; size: number };
}

function fakeHub(repos: Record<string, { commits: { id: string; date: string; files: FakeFile[] }[]; info: Record<string, unknown> }>, pageSize = 1000): Fetch {
  return async (url) => {
    const u = new URL(url);
    const p = decodeURIComponent(u.pathname);
    const json = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });
    for (const [repo, r] of Object.entries(repos)) {
      const head = r.commits[r.commits.length - 1];
      const at = (rev: string) => r.commits.find((c) => c.id === rev) ?? (rev === "main" ? head : undefined);
      let m = p.match(new RegExp(`^/api/models/${repo}/revision/(.+)$`));
      if (m) {
        const c = at(m[1]);
        return c ? json({ ...r.info, id: repo, sha: c.id }) : new Response("not found", { status: 404 });
      }
      m = p.match(new RegExp(`^/api/models/${repo}/tree/([0-9a-f]{40})$`));
      if (m) {
        const c = at(m[1]);
        if (!c) return new Response("not found", { status: 404 });
        const entries = c.files.map((f) =>
          f.lfs
            ? { type: "file", path: f.path, oid: gitBlobId(Buffer.from(`version https://git-lfs.github.com/spec/v1\noid sha256:${f.lfs.sha256}\n`)), size: f.lfs.size, lfs: { oid: f.lfs.sha256, size: f.lfs.size, pointerSize: 130 } }
            : { type: "file", path: f.path, oid: gitBlobId(f.bytes!), size: f.bytes!.length },
        );
        const cursor = Number(u.searchParams.get("cursor") ?? 0);
        const page = entries.slice(cursor, cursor + pageSize);
        const next: Record<string, string> = cursor + pageSize < entries.length ? { link: `<https://huggingface.co/api/models/${repo}/tree/${m[1]}?recursive=true&cursor=${cursor + pageSize}>; rel="next"` } : {};
        return json(page, next);
      }
      m = p.match(new RegExp(`^/api/models/${repo}/commits/(.+)$`));
      if (m) return json([...r.commits].reverse().map((c) => ({ id: c.id, date: c.date, title: "commit" })));
      m = p.match(new RegExp(`^/${repo}/resolve/([0-9a-f]{40})/(.+)$`));
      if (m) {
        const f = at(m[1])?.files.find((x) => x.path === m![2]);
        return f?.bytes ? new Response(Buffer.from(f.bytes), { status: 200 }) : new Response("not found", { status: 404 });
      }
    }
    return new Response("not found", { status: 404 });
  };
}

const enc = (s: string) => Buffer.from(s, "utf8");
const shard = (i: number) => ({ sha256: sha256(`shard-${i}`), size: 1_000_000 + i });
const C1 = "1".repeat(40);
const C2 = "2".repeat(40);

const repoFiles = (extra: FakeFile[] = []): FakeFile[] => [
  { path: "config.json", bytes: enc(JSON.stringify({ architectures: ["FooForCausalLM"], model_type: "foo", quantization_config: { quant_method: "fp8", fmt: "e4m3" } })) },
  { path: "tokenizer.json", lfs: { sha256: sha256("tok"), size: 11_000_000 } },
  { path: "tokenizer_config.json", bytes: enc(JSON.stringify({ chat_template: "{{ messages }}" })) },
  { path: "README.md", bytes: enc("# readme") },
  { path: "model-00001-of-00002.safetensors", lfs: shard(1) },
  { path: "model-00002-of-00002.safetensors", lfs: shard(2) },
  { path: "original/consolidated.00.pth", lfs: shard(99) },
  ...extra,
];

const hub = (pageSize?: number) =>
  new HubClient(
    fakeHub(
      {
        "acme/foo": {
          info: { cardData: { license: "apache-2.0", base_model: "acme/foo-base" }, tags: ["base_model:finetune:acme/foo-base"], config: { architectures: ["FooForCausalLM"] }, safetensors: { total: 123 } },
          commits: [
            { id: C1, date: "2026-01-01T00:00:00Z", files: repoFiles().filter((f) => !f.path.startsWith("model-00002")) },
            { id: C2, date: "2026-02-01T00:00:00Z", files: repoFiles() },
          ],
        },
      },
      pageSize,
    ),
  );

test("builds a manifest that pins shards by LFS sha256 and small files by their bytes", async () => {
  const m = await buildManifest(hub(), "acme/foo");
  assert.equal(m.commit, C2);
  assert.deepEqual(
    m.weights.map((w) => [w.path, w.sha256]),
    [
      ["model-00001-of-00002.safetensors", shard(1).sha256],
      ["model-00002-of-00002.safetensors", shard(2).sha256],
    ],
    "original/ consolidated checkpoints are not the served weights",
  );
  assert.equal(m.tokenizer.find((t) => t.path === "tokenizer.json")?.sha256, sha256("tok"));
  assert.equal(m.tokenizer.find((t) => t.path === "tokenizer_config.json")?.sha256, sha256(JSON.stringify({ chat_template: "{{ messages }}" })));
  assert.equal(m.chatTemplate?.source, "tokenizer_config.json");
  assert.deepEqual(m.quantization, { class: "fp8", raw: "config.json quantization_config.quant_method=fp8 fmt=e4m3" });
  assert.deepEqual(m.licence, { id: "apache-2.0", name: null, link: null, class: "permissive", needsReview: false });
  assert.deepEqual(m.baseModel, { repos: ["acme/foo-base"], relation: "finetune" });
  assert.equal(m.weightsRoot, merkleRoot(m.weights));
  assert.equal(m.manifestRoot, merkleRoot([...m.weights, ...m.tokenizer, ...m.config]));
  assert.equal(m.totals.shards, 2);
  // Pagination gives the same manifest.
  assert.deepEqual(await buildManifest(hub(2), "acme/foo"), m);
});

test("a Mistral repo's second copy of the weights (consolidated.safetensors) is not pinned", async () => {
  const files: FakeFile[] = [
    { path: "config.json", bytes: enc(JSON.stringify({ architectures: ["MistralForCausalLM"] })) },
    { path: "consolidated.safetensors", lfs: shard(7) },
    { path: "model.safetensors", lfs: shard(8) },
  ];
  const m = await buildManifest(new HubClient(fakeHub({ "acme/mistral": { info: {}, commits: [{ id: C1, date: "2026-01-01T00:00:00Z", files }] } })), "acme/mistral");
  assert.deepEqual(m.weights.map((w) => w.path), ["model.safetensors"]);
  // With no Hugging Face copy beside it, the consolidated file is the model.
  const only = await buildManifest(new HubClient(fakeHub({ "acme/only": { info: {}, commits: [{ id: C1, date: "2026-01-01T00:00:00Z", files: files.filter((f) => f.path !== "model.safetensors") }] } })), "acme/only");
  assert.deepEqual(only.weights.map((w) => w.path), ["consolidated.safetensors"]);
});

test("refuses what it cannot pin exactly", async () => {
  const bad = (files: FakeFile[]) =>
    new HubClient(fakeHub({ "acme/bad": { info: {}, commits: [{ id: C1, date: "2026-01-01T00:00:00Z", files }] } }));
  await assert.rejects(buildManifest(bad([{ path: "model.safetensors", bytes: enc("not lfs") }]), "acme/bad"), /not in LFS/);
  await assert.rejects(buildManifest(bad([{ path: "README.md", bytes: enc("x") }]), "acme/bad"), /no weight files/);
  await assert.rejects(
    buildManifest(bad([{ path: "a-Q4_K_M.gguf", lfs: shard(1) }, { path: "a-Q8_0.gguf", lfs: shard(2) }]), "acme/bad"),
    /holds 2 GGUF files; pass ggufFile/,
  );
  const g = await buildManifest(bad([{ path: "a-Q4_K_M.gguf", lfs: shard(1) }, { path: "a-Q8_0.gguf", lfs: shard(2) }]), "acme/bad", "main", { ggufFile: "a-Q8_0.gguf" });
  assert.deepEqual([g.format, g.quantization.class, g.weights.map((w) => w.path)], ["gguf", "int8", ["a-Q8_0.gguf"]]);
  // Bytes served for a small file that do not match the tree's git blob id.
  const lying: Fetch = async (url, init) => {
    const res = await fakeHub({ "acme/foo": { info: {}, commits: [{ id: C1, date: "2026-01-01T00:00:00Z", files: repoFiles() }] } })(url, init);
    return url.includes("/resolve/") && url.endsWith("config.json") ? new Response(enc('{"tampered":true}')) : res;
  };
  await assert.rejects(buildManifest(new HubClient(lying), "acme/foo"), /git blob id/);
});

test("provenance finds the earliest commit containing every shard", async () => {
  const m = await buildManifest(hub(), "acme/foo");
  assert.deepEqual(await earliestCommitWithWeights(hub(), m), { commit: C2, date: "2026-02-01T00:00:00Z" });
  const firstShardOnly = { repo: m.repo, weights: m.weights.slice(0, 1) };
  assert.deepEqual(await earliestCommitWithWeights(hub(), firstShardOnly), { commit: C1, date: "2026-01-01T00:00:00Z" });
});

test("merkle roots are order-independent and proofs verify", () => {
  const files = [1, 2, 3, 4, 5].map((i) => ({ path: `f${i}`, sha256: sha256(`f${i}`) }));
  assert.equal(merkleRoot(files), merkleRoot([...files].reverse()));
  assert.notEqual(merkleRoot(files), merkleRoot(files.slice(1)));
  assert.notEqual(merkleRoot(files), merkleRoot([{ ...files[0], path: "renamed" }, ...files.slice(1)]), "the path is part of the leaf");
  assert.equal(merkleRoot([]), sha256(""));
  for (const f of files) assert.ok(verifyMerkleProof(f, merkleProof(files, f.path), merkleRoot(files)), f.path);
  assert.ok(!verifyMerkleProof({ path: "f1", sha256: sha256("other") }, merkleProof(files, "f1"), merkleRoot(files)));
  assert.throws(() => merkleRoot([files[0], files[0]]), /duplicate/);
});

test("quantization and licence classes follow the configs the launch models actually publish", () => {
  assert.equal(quantFromHub({ quantization_config: { quant_method: "mxfp4" } }, undefined).class, "mxfp4"); // gpt-oss-120b
  // MLX builds: `quantization: {group_size, bits, mode?}` and no quant_method (mlx-community/Qwen3-0.6B-4bit).
  assert.equal(quantFromHub({ quantization: { group_size: 64, bits: 4 }, quantization_config: { group_size: 64, bits: 4 } }, { U32: 1, BF16: 1 }).class, "int4");
  assert.equal(quantFromHub({ quantization: { group_size: 64, bits: 8 } }, undefined).class, "int8");
  assert.equal(quantFromHub({ quantization: { group_size: 32, bits: 4, mode: "mxfp4" } }, undefined).class, "mxfp4");
  assert.equal(quantFromHub({ quantization: { group_size: 64, bits: 3 } }, undefined).class, "unknown");
  assert.equal(quantFromHub({ text_config: { quantization_config: { quant_method: "compressed-tensors", format: "mxfp4-pack-quantized", config_groups: { g: { format: "mxfp4-pack-quantized", weights: { type: "float", num_bits: 4 } } } } } }, undefined).class, "mxfp4"); // Kimi K3
  const nvfp4 = quantFromHub({ quantization_config: { quant_method: "modelopt", quant_algo: "MIXED_PRECISION", quantized_layers: { a: { quant_algo: "NVFP4" }, b: { quant_algo: "NVFP4" }, c: { quant_algo: "FP8" } } } }, undefined);
  assert.deepEqual(nvfp4, { class: "nvfp4", raw: "quantization_config.quant_method=modelopt quant_algo=mixed_precision layers nvfp4=2 fp8=1" }); // Nemotron 3 Ultra NVFP4
  assert.equal(quantFromHub({ quantization_config: { quant_method: "gptq", bits: 4 } }, undefined).class, "int4");
  assert.equal(quantFromHub({}, { BF16: 10, F32: 1 }).class, "bf16");
  assert.equal(quantFromHub({}, { U8: 10 }).class, "unknown", "packed bytes without a config are not guessed");
  assert.equal(quantFromGguf("Q4_K_M"), "int4");
  assert.equal(quantFromGguf("Q8_0"), "int8");
  assert.equal(quantFromGguf("Q3_K_S"), "unknown", "a 3-bit quant is not reported as int4");
  assert.equal(quantFromGguf("BF16"), "bf16");
  assert.equal(classifyLicence("apache-2.0"), "permissive");
  assert.equal(classifyLicence("MIT"), "permissive");
  assert.equal(classifyLicence("other"), "custom");
  assert.equal(classifyLicence("llama3.2"), "custom");
  assert.equal(classifyLicence("cc-by-nc-4.0"), "non-commercial");
  assert.equal(classifyLicence("agpl-3.0"), "copyleft");
});

test("the committed launch catalogue pins Qwen3-8B exactly as the research read it (SUP appendix E5)", () => {
  const cat = JSON.parse(readFileSync(new URL("../registry/launch-catalogue.json", import.meta.url), "utf8")) as { models: { slug: string; manifest?: ModelManifest; error?: string }[] };
  const q = cat.models.find((m) => m.slug === "qwen3-8b")?.manifest;
  assert.ok(q);
  assert.equal(q.commit, "b968826d9c46dd6066d109eabc6255188de91218");
  assert.equal(q.licence.id, "apache-2.0");
  assert.deepEqual(
    q.weights.map((w) => w.sha256),
    [
      "31d6a825ae35f11fb85b195b4c42c146c051e446433125a215336abdf95cbf5f",
      "5991236cea6fe21f3d43cab0f0e84448734fbbe0789816202989f2ddc9d18282",
      "c5185c4794be2d8a9784d5753c9922db38df478ce11f9ed0b415b7304d896836",
      "b5ee7de71fbf17db3d5704e0c8f2bc7d005ca9e1d7ca2aeb19827b0cfcaa917a",
      "20c2d6366ab85c90786ccdd829cd2b9e7d30ef3b2ebbb998280e7e4014b542ff",
    ],
  );
  assert.equal(q.tokenizer.find((t) => t.path === "tokenizer.json")?.sha256, "aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4");
  for (const m of cat.models) {
    assert.ok(m.manifest, `${m.slug}: ${m.error}`);
    assert.equal(m.manifest.weightsRoot, merkleRoot(m.manifest.weights), `${m.slug} weightsRoot`);
    assert.match(m.manifest.commit, /^[0-9a-f]{40}$/);
  }
});

test("cusp.json claims parse strictly; the royalty ceiling is K12's parameter", () => {
  const payout = Keypair.generate().publicKey.toBase58();
  assert.deepEqual(parseClaim(JSON.stringify({ schema: "cusp.claim/1", payout, royalty_bps: 250 }), { maxRoyaltyBps: 1000 }), { ok: true, claim: { schema: "cusp.claim/1", payout, royaltyBps: 250, contact: null } });
  const err = (o: unknown, max = 1000) => {
    const r = parseClaim(typeof o === "string" ? o : JSON.stringify(o), { maxRoyaltyBps: max });
    return r.ok ? null : r.error;
  };
  assert.match(err("{nope")!, /not valid JSON/);
  assert.match(err({ schema: "cusp.claim/2", payout })!, /unknown schema/);
  assert.match(err({ schema: "cusp.claim/1", payout: "not-an-address" })!, /valid Solana address/);
  assert.match(err({ schema: "cusp.claim/1", payout, royalty_bps: 1001 })!, /above the 1000 ceiling/);
  assert.match(err({ schema: "cusp.claim/1", payout, royalty_bps: 1.5 })!, /integer/);
  assert.match(err({ schema: "cusp.claim/1", payout, royalty_bps: 1 }, 0)!, /above the 0 ceiling/);
  assert.match(err({ schema: "cusp.claim/1", payout, extra: 1 })!, /unknown fields/);
});

test("live: Qwen3-8B@b968826 from the real Hub matches the catalogue (CUSP_LIVE_HUB=1)", { skip: process.env.CUSP_LIVE_HUB !== "1" }, async () => {
  const live = await buildManifest(new HubClient(), "Qwen/Qwen3-8B", "b968826d9c46dd6066d109eabc6255188de91218");
  const cat = JSON.parse(readFileSync(new URL("../registry/launch-catalogue.json", import.meta.url), "utf8")) as { models: { slug: string; manifest?: ModelManifest }[] };
  const q = cat.models.find((m) => m.slug === "qwen3-8b")!.manifest!;
  assert.equal(live.weightsRoot, q.weightsRoot);
  assert.equal(live.manifestRoot, q.manifestRoot);
});

test("hub client: the default fetch is not called as a method (Workers throw Illegal invocation)", async (t) => {
  let self: unknown = "not called";
  t.mock.method(globalThis, "fetch", function (this: unknown) {
    self = this;
    return Promise.resolve(new Response("{}"));
  });
  await new HubClient().file("a/b", "0".repeat(40), "config.json");
  assert.ok(self === undefined || self === globalThis);
});
