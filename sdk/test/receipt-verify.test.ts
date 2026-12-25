import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair } from "@solana/web3.js";
import { bytesToHex } from "@noble/hashes/utils";

import { merkleProof, merkleRoot, receiptLeafBytes } from "../src/program/merkle";
import {
  countersign,
  encodeB64Json,
  publicKeyOf,
  receiptTimingProblem,
  receiptV1Hash,
  requestHashV1,
  responseHashV1,
  seedFromSecretKey,
  signReceiptV1,
  signTimingStatement,
  verifyReceiptV1,
  type ReceiptV1,
  type SignedReceiptV1,
} from "../src/receipt-v1";
import { checkCompletion } from "../src/response";
import { evidenceOf, receiptLeafHex, rootFromProof, verify, type AnswerVerdict } from "../src/receipt-verify";

const provider = seedFromSecretKey(Keypair.generate().secretKey);
const gateway = seedFromSecretKey(Keypair.generate().secretKey);
const stranger = seedFromSecretKey(Keypair.generate().secretKey);

const request = { model: "qwen/qwen3-8b", messages: [{ role: "user", content: "What is 2+2?" }], max_tokens: 32, seed: 7 };
const answer = { content: "4", finish_reason: "stop" };
const T0 = 1_798_000_000_000;

function receipt(over: Partial<ReceiptV1> = {}): ReceiptV1 {
  return {
    v: 1,
    requestId: "01JTESTVERIFY00000000000000",
    provider: "Prov1der11111111111111111111111111111111111",
    signer: publicKeyOf(provider),
    model: "qwen/qwen3-8b",
    manifestRoot: "ab".repeat(32),
    quantization: "int4",
    kvCacheDtype: null,
    engine: "llama.cpp",
    engineVersion: "b6000",
    gpuClass: "apple-m5-24gb",
    servedVia: "self",
    upstream: null,
    sampling: { temperature: null, top_p: null, top_k: null, max_tokens: 32, seed: 7 },
    requestHash: requestHashV1(request),
    responseHash: responseHashV1(answer),
    promptTokens: 14,
    completionTokens: 2,
    cachedTokens: 0,
    reasoningTokens: 0,
    finishReason: "stop",
    ttftMs: 40,
    latencyMs: 90,
    timing: { receivedAt: T0 + 5, firstTokenAt: T0 + 45, lastTokenAt: T0 + 88 },
    servedAt: T0 + 95,
    offerVersion: 1,
    nonce: "00".repeat(16),
    ...over,
  };
}

/** Everything the gateway hands out for one answer, signed honestly, with the hour's anchor over three receipts. */
function evidence(r: ReceiptV1 = receipt(), signer = provider) {
  const signed = signReceiptV1(signer, r);
  const hash = receiptV1Hash(r);
  const countersignature = countersign(gateway, { requestId: r.requestId, receiptHash: hash, billedMicro: "42", payer: "acct1", channel: null, cumulativeMicro: null });
  const timingStatement = signTimingStatement(gateway, {
    requestId: r.requestId,
    receiptHash: hash,
    requestHash: r.requestHash,
    provider: r.provider,
    acceptedAt: T0,
    dispatchedAt: T0 + 2,
    firstTokenAt: T0 + 60,
    lastTokenAt: T0 + 101,
    doneAt: T0 + 110,
  });
  const others = ["11".repeat(32), "22".repeat(32)];
  const leaves = [hash, ...others].map((h) => receiptLeafBytes(h));
  const anchor = { epoch: Math.floor(T0 / 3_600_000), root: bytesToHex(merkleRoot(leaves)), proof: merkleProof(leaves, receiptLeafBytes(hash)).map((p) => bytesToHex(p)), signature: "sig", uri: null, leaves_hash: null };
  return { receipt: signed, countersignature, timingStatement, anchor, requestId: r.requestId, provider: r.provider, model: r.model, manifestRoot: r.manifestRoot, costMicro: "42" };
}

const status = (v: AnswerVerdict, id: string) => v.checks.find((c) => c.id === id)?.status;
const failed = (v: AnswerVerdict) => v.checks.filter((c) => c.status === "fail").map((c) => c.id);

test("an honest answer passes every check, including both clocks and the root on Solana", () => {
  const e = evidence();
  const v = verify(e, answer, { request, registeredSigners: [publicKeyOf(provider)], gatewayKey: publicKeyOf(gateway), payer: "acct1", anchoredRoot: e.anchor.root });
  assert.equal(v.ok, true, JSON.stringify(v.checks, null, 1));
  assert.deepEqual(v.checks.filter((c) => c.status === "skip"), []);
  for (const id of ["signature", "registered", "request", "response", "timing", "countersignature", "billed", "gateway-timing", "timing-fits", "anchor", "anchor-chain"]) assert.equal(status(v, id), "pass", id);
  assert.match(v.checks.find((c) => c.id === "timing")!.says, /first token 40 ms later, last token 83 ms later/);
});

test("the anchor proof agrees with the program's own Merkle code", () => {
  const e = evidence();
  assert.equal(rootFromProof(receiptV1Hash(e.receipt.receipt), e.anchor.proof), e.anchor.root);
  assert.equal(receiptLeafHex("aa".repeat(32)).length, 64);
});

test("changing any signed field, the timing included, breaks the provider's signature", () => {
  const e = evidence();
  const r = e.receipt.receipt;
  const edits: Partial<ReceiptV1>[] = [
    { model: "qwen/qwen3-32b" },
    { completionTokens: 3 },
    { manifestRoot: "cd".repeat(32) },
    { timing: { ...r.timing!, firstTokenAt: r.timing!.firstTokenAt! - 20 } },
    { timing: { ...r.timing!, receivedAt: r.timing!.receivedAt + 1 } },
    { ttftMs: 20 },
  ];
  for (const edit of edits) {
    const tampered: SignedReceiptV1 = { ...e.receipt, receipt: { ...r, ...edit } };
    const v = verify({ ...e, receipt: tampered }, answer, { request });
    assert.equal(status(v, "signature"), "fail", JSON.stringify(edit));
    assert.equal(status(v, "timing"), "fail", "times under a broken signature are not the provider's");
    // The gateway signed the original receipt, so its countersignature no longer covers the edited one.
    assert.equal(status(v, "countersignature"), "fail", JSON.stringify(edit));
    assert.equal(status(v, "gateway-timing"), "fail", JSON.stringify(edit));
    assert.equal(status(v, "anchor"), "fail", JSON.stringify(edit));
    assert.equal(v.ok, false);
  }
});

test("removing the signed timing breaks the signature too", () => {
  const e = evidence();
  const { timing: _gone, ...rest } = e.receipt.receipt;
  const v = verify({ ...e, receipt: { ...e.receipt, receipt: rest as ReceiptV1 } }, answer);
  assert.equal(status(v, "signature"), "fail");
});

test("a receipt re-signed by another key fails the registered-key check", () => {
  const r = receipt({ signer: publicKeyOf(stranger) });
  const v = verify(evidence(r, stranger), answer, { request, registeredSigners: [publicKeyOf(provider)] });
  assert.equal(status(v, "signature"), "pass");
  assert.deepEqual(failed(v), ["registered"]);
});

test("times that do not hold together fail, even when signed", () => {
  const cases: [Partial<ReceiptV1>, RegExp][] = [
    [{ timing: { receivedAt: T0 + 5, firstTokenAt: T0 + 2, lastTokenAt: T0 + 88 } }, /before the request was received/],
    [{ timing: { receivedAt: T0 + 5, firstTokenAt: T0 + 45, lastTokenAt: T0 + 30 } }, /last token is timed before the first/],
    [{ timing: { receivedAt: T0 + 5, firstTokenAt: T0 + 90, lastTokenAt: T0 + 91 } }, /time to first token is 40 ms/],
    [{ timing: { receivedAt: T0 + 5, firstTokenAt: T0 + 45, lastTokenAt: T0 + 400 } }, /total time is 90 ms/],
    [{ timing: { receivedAt: T0 + 5, firstTokenAt: T0 + 45, lastTokenAt: null } }, /only one of/],
  ];
  for (const [edit, why] of cases) {
    const v = verify(evidence(receipt(edit)), answer);
    assert.equal(status(v, "signature"), "pass");
    assert.equal(status(v, "timing"), "fail");
    assert.match(v.checks.find((c) => c.id === "timing")!.says, why);
    // The gateway's own receipt check refuses such a receipt as well.
    const g = verifyReceiptV1(evidence(receipt(edit)).receipt);
    assert.equal(g.checks.find((c) => c.name === "timing")?.ok, false);
  }
});

test("a provider that claims to be faster than the gateway could have seen fails the clock comparison", () => {
  // Signed by the provider and internally consistent: 10 ms to first token. The gateway saw 58 ms from dispatch.
  const fast = receipt({ ttftMs: 10, timing: { receivedAt: T0 + 5, firstTokenAt: T0 + 15, lastTokenAt: T0 + 20 } });
  const v = verify(evidence(fast), answer, { timingSlackMs: 5 });
  assert.equal(status(v, "timing"), "pass");
  assert.equal(status(v, "timing-fits"), "pass", "a faster provider fits inside the gateway's window");
  const slow = receipt({ ttftMs: 140, latencyMs: 200, timing: { receivedAt: T0 + 5, firstTokenAt: T0 + 145, lastTokenAt: T0 + 199 } });
  const w = verify(evidence(slow), answer);
  assert.equal(status(w, "timing"), "pass");
  assert.deepEqual(failed(w), ["timing-fits"]);
  assert.match(w.checks.find((c) => c.id === "timing-fits")!.says, /measured only 58 ms and 99 ms/);
});

test("a gateway timing statement that is edited, moved to another receipt or signed by another key fails", () => {
  const e = evidence();
  const edited = { ...e.timingStatement, firstTokenAt: e.timingStatement.firstTokenAt! + 500 };
  assert.deepEqual(failed(verify({ ...e, timingStatement: edited }, answer)), ["gateway-timing"]);
  const other = evidence(receipt({ requestId: "01JOTHERREQUEST000000000000" }));
  assert.deepEqual(failed(verify({ ...e, timingStatement: other.timingStatement }, answer)), ["gateway-timing"]);
  const r = e.receipt.receipt;
  const forged = signTimingStatement(stranger, { requestId: r.requestId, receiptHash: receiptV1Hash(r), requestHash: r.requestHash, provider: r.provider, acceptedAt: T0, dispatchedAt: T0 + 1, firstTokenAt: T0 + 60, lastTokenAt: T0 + 100, doneAt: T0 + 110 });
  assert.deepEqual(failed(verify({ ...e, timingStatement: forged }, answer)), ["gateway-timing"]);
});

test("a countersignature with a raised bill, for another receipt, or by an unpinned key fails", () => {
  const e = evidence();
  assert.deepEqual(failed(verify({ ...e, countersignature: { ...e.countersignature, billedMicro: "43" } }, answer)), ["countersignature", "billed"]);
  const other = evidence(receipt({ completionTokens: 5 }));
  assert.ok(failed(verify({ ...e, countersignature: other.countersignature }, answer)).includes("countersignature"));
  assert.deepEqual(failed(verify(e, answer, { gatewayKey: publicKeyOf(stranger) })), ["gateway-key", "gateway-timing"]);
  assert.deepEqual(failed(verify({ ...e, countersignature: null }, answer)), ["countersignature"]);
});

test("a different answer, request or model fails its hash check", () => {
  const e = evidence();
  assert.deepEqual(failed(verify(e, { content: "5", finish_reason: "stop" })), ["response"]);
  assert.deepEqual(failed(verify(e, answer, { request: { ...request, messages: [{ role: "user", content: "What is 3+3?" }] } })), ["request"]);
  assert.deepEqual(failed(verify({ ...e, model: "openai/gpt-oss-20b" }, answer)), ["model"]);
});

test("an anchor for another receipt, or a different root on Solana, fails", () => {
  const e = evidence();
  const other = evidence(receipt({ nonce: "ff".repeat(16) }));
  assert.deepEqual(failed(verify({ ...e, anchor: other.anchor }, answer)), ["anchor"]);
  assert.deepEqual(failed(verify(e, answer, { anchoredRoot: "00".repeat(32) })), ["anchor-chain"]);
  assert.deepEqual(failed(verify(e, answer, { anchoredRoot: null })), ["anchor-chain"]);
});

test("a receipt from a node without timing still verifies, with the timing checks skipped", () => {
  const { timing: _t, ...old } = receipt();
  const v = verify(evidence(old as ReceiptV1), answer);
  assert.equal(v.ok, true, JSON.stringify(failed(v)));
  assert.equal(status(v, "timing"), "skip");
  assert.equal(status(v, "timing-fits"), undefined);
  assert.equal(receiptTimingProblem(old as ReceiptV1), undefined);
});

test("evidence is read from every shape CUSP hands out", () => {
  const e = evidence();
  const meta = { ...e, tier: "signed", checks: [] };
  const completion = { id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "4" }, finish_reason: "stop" }], cusp: meta };
  const chunks = [
    { choices: [{ index: 0, delta: { content: "4" }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 14, completion_tokens: 2 }, cusp: meta },
  ];
  const generation = { id: e.requestId, model: e.model, provider: e.provider, cost_micro: "42", receipt: e.receipt, countersignature: e.countersignature, timing_statement: e.timingStatement, anchor: e.anchor };
  for (const [name, input] of [
    ["completion", completion],
    ["chunks", chunks],
    ["completion as JSON text", JSON.stringify(completion)],
  ] as const) {
    const v = verify(input);
    assert.equal(v.ok, true, name);
    assert.equal(status(v, "response"), "pass", `${name} carries its own answer`);
  }
  for (const [name, input] of [
    ["cusp object", meta],
    ["generation record", generation],
    ["bare signed receipt", e.receipt],
    ["base64 header", encodeB64Json(e.receipt)],
    ["the verify endpoint's answer", { ok: true, checks: [], evidence: e }],
  ] as const) {
    const v = verify(input, answer);
    assert.equal(v.ok, true, `${name}: ${JSON.stringify(failed(v))}`);
    assert.equal(status(v, "signature"), "pass", name);
    assert.equal(v.receiptHash, receiptV1Hash(e.receipt.receipt));
  }
  assert.equal(evidenceOf(generation)!.evidence.timingStatement?.signer, publicKeyOf(gateway));
  assert.equal(evidenceOf("not a receipt"), null);
  const none = verify({ hello: 1 });
  assert.equal(none.ok, false);
  assert.deepEqual(failed(none), ["receipt"]);
});

test("checkCompletion checks the gateway's timing statement when one is there", () => {
  const e = evidence();
  const completion = { choices: [{ index: 0, message: { role: "assistant", content: "4" }, finish_reason: "stop" }], cusp: { ...e, tier: "signed" } };
  assert.equal(checkCompletion(completion, { request }).ok, true);
  const bad = { ...completion, cusp: { ...completion.cusp, timingStatement: { ...e.timingStatement, doneAt: e.timingStatement.doneAt + 1 } } };
  const c = checkCompletion(bad, { request });
  assert.equal(c.ok, false);
  assert.deepEqual(c.checks.filter((x) => !x.ok).map((x) => x.name), ["timing statement"]);
});
