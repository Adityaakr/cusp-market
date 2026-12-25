import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Keypair } from "@solana/web3.js";

import { countersign, publicKeyOf, receiptV1Hash, requestHashV1, responseHashV1, seedFromSecretKey, signReceiptV1, type ReceiptV1 } from "../src/receipt-v1";
import { parseArgs, run } from "../src/receipt-cli";

const key = seedFromSecretKey(Keypair.generate().secretKey);
const gw = seedFromSecretKey(Keypair.generate().secretKey);
const request = { model: "qwen/qwen3-8b", messages: [{ role: "user", content: "hi" }], max_tokens: 8, seed: 1 };
const answer = { content: "hello", finish_reason: "stop" };
const r: ReceiptV1 = {
  v: 1, requestId: "01MCLITEST0000000000000000", provider: "Prov1der11111111111111111111111111111111111", signer: publicKeyOf(key), model: "qwen/qwen3-8b",
  manifestRoot: "ab".repeat(32), quantization: "int4", kvCacheDtype: null, engine: "llama.cpp", engineVersion: "b1", gpuClass: null, servedVia: "self", upstream: null,
  sampling: { temperature: null, top_p: null, top_k: null, max_tokens: 8, seed: 1 }, requestHash: requestHashV1(request), responseHash: responseHashV1(answer),
  promptTokens: 5, completionTokens: 1, cachedTokens: 0, reasoningTokens: 0, finishReason: "stop", ttftMs: 12, latencyMs: 20,
  timing: { receivedAt: 1_798_000_000_000, firstTokenAt: 1_798_000_000_012, lastTokenAt: 1_798_000_000_019 }, servedAt: 1_798_000_000_021, offerVersion: 1, nonce: "00".repeat(16),
};
const signed = signReceiptV1(key, r);
const cs = countersign(gw, { requestId: r.requestId, receiptHash: receiptV1Hash(r), billedMicro: "3", payer: "a", channel: null, cumulativeMicro: null });

const dir = mkdtempSync(join(tmpdir(), "cusp-receipt-"));
const file = (name: string, v: unknown) => {
  const p = join(dir, name);
  writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v));
  return p;
};

test("parseArgs: usage, options and mistakes", () => {
  assert.match(parseArgs([]) as string, /^usage/);
  assert.match(parseArgs(["verify"]) as string, /request id, a file/);
  assert.match(parseArgs(["verify", "a", "b"]) as string, /one receipt at a time/);
  assert.match(parseArgs(["verify", "a", "--nope"]) as string, /unknown option/);
  assert.deepEqual(parseArgs(["verify", "x.json", "--offline", "--json", "--api", "http://h/"]), { target: "x.json", api: "http://h", rpc: "https://api.devnet.solana.com", offline: true, gateway: false, json: true });
});

test("an honest receipt file with its request and answer exits 0; any tampering exits 1 and names the check", async () => {
  const lines: string[] = [];
  const ev = { receipt: signed, countersignature: cs, requestId: r.requestId, provider: r.provider, model: r.model, manifestRoot: r.manifestRoot, costMicro: "3", tier: "signed" };
  const ok = await run(["verify", file("ok.json", ev), "--offline", "--request", file("req.json", request), "--response", file("resp.json", answer)], (s) => lines.push(s));
  assert.equal(ok, 0, lines.join("\n"));
  assert.match(lines.join("\n"), /pass {2}The provider signed its timing/);
  assert.match(lines.join("\n"), /0 failed/);

  const cases: [string, unknown, string][] = [
    ["model.json", { ...ev, receipt: { ...signed, receipt: { ...r, model: "qwen/qwen3-32b" } } }, "Signed by the provider"],
    ["timing.json", { ...ev, receipt: { ...signed, receipt: { ...r, timing: { ...r.timing!, firstTokenAt: r.timing!.firstTokenAt! - 10 } } } }, "Signed by the provider"],
    ["bill.json", { ...ev, countersignature: { ...cs, billedMicro: "30" } }, "Countersigned by CUSP"],
  ];
  for (const [name, v, label] of cases) {
    const out: string[] = [];
    assert.equal(await run(["verify", file(name, v), "--offline", "--json"], (s) => out.push(s)), 1, name);
    const verdict = JSON.parse(out.join("")) as { checks: { label: string; status: string }[] };
    assert.equal(verdict.checks.find((c) => c.label === label)?.status, "fail", name);
  }
  const other: string[] = [];
  assert.equal(await run(["verify", file("ok2.json", ev), "--offline", "--response", file("other.json", { content: "bye", finish_reason: "stop" })], (s) => other.push(s)), 1);
  assert.match(other.join("\n"), /FAIL {2}Signed for this answer/);
});

test("bad input exits 2", async () => {
  const out: string[] = [];
  assert.equal(await run(["verify", "not a file or id!"], (s) => out.push(s)), 2);
  assert.equal(await run(["oops"], (s) => out.push(s)), 2);
});
