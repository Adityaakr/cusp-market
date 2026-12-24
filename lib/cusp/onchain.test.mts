import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { receiptKeyAccount, receiptsAnchorAccount, stakeVault } from "@cusp/sdk/provider-tx";
import { receiptV1Hash } from "@cusp/sdk/receipt-v1";
import { foldProof, receiptLeaf } from "./merkle.ts";
import { anchorRoot, keyProvider, readEvidence, readStakes, vaultMicro } from "./onchain.ts";

const live = JSON.parse(readFileSync(new URL("./fixtures/live-anchored-generation.json", import.meta.url), "utf8"));
const unhex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16));
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

test("the receipts anchor address is the account the gateway posted to on chain", () => {
  assert.equal(receiptsAnchorAccount(499481), "Lff9SjXW5adAw5trvCYyzhLiL5RR1FmWzXJXNzL3Rud");
});

test("a live receipt's proof folds, step by step, to the root it was anchored under", () => {
  const steps = foldProof(receiptLeaf(receiptV1Hash(live.receipt.receipt)), live.anchor.proof);
  assert.equal(steps.length, live.anchor.proof.length + 1);
  assert.equal(steps.at(-1), live.anchor.root);
});

test("account layouts: root after kind and epoch, provider after the discriminator, amount after mint and owner", () => {
  const anchor = new Uint8Array(200);
  anchor.set(unhex(live.anchor.root), 17);
  assert.equal(anchorRoot(anchor), live.anchor.root);
  const vault = new Uint8Array(165);
  new DataView(vault.buffer).setBigUint64(64, 10_000_000n, true);
  assert.equal(vaultMicro(vault), 10_000_000n);
  for (const read of [anchorRoot, keyProvider, vaultMicro]) {
    assert.equal(read(null), null);
    assert.equal(read(new Uint8Array(4)), null);
  }
});

test("missing accounts read as null, and an RPC without an answer throws instead of looking like one", async (t) => {
  const asked: string[][] = [];
  const anchor = new Uint8Array(200);
  anchor.set(unhex(live.anchor.root), 17);
  const fetchMock = t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const addresses = JSON.parse(String(init.body)).params[0] as string[];
    asked.push(addresses);
    return Response.json({ result: { value: addresses.map((a) => (a === receiptsAnchorAccount(499481) ? { data: [b64(anchor), "base64"] } : null)) } });
  });
  const signer = live.receipt.receipt.signer;
  assert.deepEqual(await readEvidence({ signer, epoch: 499481 }), { root: live.anchor.root, keyProvider: null });
  assert.deepEqual(await readEvidence({ signer, epoch: null }), { root: null, keyProvider: null });
  assert.deepEqual(await readStakes([live.provider]), [null]);
  assert.deepEqual(asked, [[receiptKeyAccount(signer), receiptsAnchorAccount(499481)], [receiptKeyAccount(signer)], [stakeVault(live.provider)]]);
  fetchMock.mock.mockImplementation(async () => Response.json({ error: { code: 429 } }));
  await assert.rejects(readStakes([live.provider]));
});
