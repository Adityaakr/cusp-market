import assert from "node:assert/strict";
import { test } from "node:test";

import { newSigningKey, requestHash, responseHash, signReceipt, verifyReceipt, type ServeReceipt } from "@cusp/sdk";

import { countTokens, promptTokens, STUB_LABEL, stubComplete, stubWeightsHash } from "../src/shared/stub-llm";

const req = { messages: [{ role: "user", content: "price a block of inference" }], max_tokens: 40, temperature: 0, seed: 1 };

test("the stub is labeled and deterministic per weights", () => {
  const w = stubWeightsHash("llama-3.1-8b-instruct");
  const a = stubComplete(w, req);
  const b = stubComplete(w, req);
  assert.equal(a.content, b.content);
  assert.ok(a.content.startsWith(STUB_LABEL), "every stub completion is labeled");
  assert.equal(a.completionTokens, 40);
  assert.equal(a.promptTokens, promptTokens(req.messages));
  assert.equal(countTokens(a.content), a.completionTokens);
});

test("different weights give different output, which is what spot checks catch", () => {
  const honest = stubComplete(stubWeightsHash("llama-3.1-8b-instruct"), req).content;
  const cheap = stubComplete(stubWeightsHash("llama-3.2-1b-instruct"), req).content;
  assert.notEqual(honest, cheap);
  assert.notEqual(responseHash(honest), responseHash(cheap));
});

test("a receipt binds the request, the response and the weights", () => {
  const key = newSigningKey();
  const weights = stubWeightsHash("llama-3.1-8b-instruct");
  const body = { model: "cusp-stub/llama-3.1-8b-instruct", ...req };
  const out = stubComplete(weights, req);
  const receipt: ServeReceipt = {
    v: 1,
    provider: key.publicKey.toBase58(),
    signer: key.publicKey.toBase58(),
    block: null,
    channel: null,
    model: body.model,
    weightsHash: weights,
    requestHash: requestHash(body),
    responseHash: responseHash(out.content),
    promptTokens: out.promptTokens,
    completionTokens: out.completionTokens,
    totalTokens: out.promptTokens + out.completionTokens,
    latencyMs: 5,
    servedAt: Date.now(),
    nonce: "00",
  };
  const signed = signReceipt(key, receipt);
  const expect = { receiptSigner: key.publicKey, weightsHash: weights, model: body.model, requestHash: requestHash(body), responseText: out.content };
  assert.equal(verifyReceipt(signed, expect).ok, true);
  assert.equal(verifyReceipt(signed, { ...expect, responseText: out.content + " extra" }).ok, false);
  assert.equal(verifyReceipt(signed, { ...expect, weightsHash: stubWeightsHash("llama-3.2-1b-instruct") }).ok, false);
});
