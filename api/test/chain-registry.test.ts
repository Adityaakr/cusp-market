import assert from "node:assert/strict";
import { test } from "node:test";

import { encodeBase58 } from "@cusp/sdk/base58";
import { Keypair } from "@solana/web3.js";

import { gatewayStatus, namedOffers, offerFor, readRegistry } from "../src/chain/registry";
import { CATALOG } from "../src/catalog/models";
import { concat, pubkeyBytes, toBase64, u32le, u64le, type JsonRpc } from "../src/payments/solana";

const DISC = { provider: [164, 180, 71, 17, 75, 216, 80, 195], receiptKey: [226, 151, 40, 13, 221, 247, 64, 237], offer: [215, 88, 60, 71, 170, 162, 73, 229] };
const str = (s: string) => concat(u32le(new TextEncoder().encode(s).length), new TextEncoder().encode(s));
const hexBytes = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
const zeros = (n: number) => new Uint8Array(n);

const authority = Keypair.generate().publicKey.toBase58();
const CIRCLE = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const nodeKey = Keypair.generate().publicKey.toBase58();
const qwen = CATALOG.find((m) => m.id === "qwen/qwen3-8b")!;
const root = qwen.manifests[0]!.root;

function provider(status: number): Uint8Array {
  return concat(Uint8Array.from(DISC.provider), pubkeyBytes(authority), str("demo operator"), str("https://x"), zeros(32), Uint8Array.of(status), zeros(32), zeros(8), zeros(32), u64le(10_000_000n), zeros(8), zeros(8), zeros(32), zeros(32), Uint8Array.of(1), Uint8Array.of(1, 0), zeros(8), Uint8Array.of(255, 254));
}
function offer(r: string, version: number, active: boolean, priceIn = 50_000n): Uint8Array {
  return concat(Uint8Array.from(DISC.offer), pubkeyBytes(authority), hexBytes(r), u64le(priceIn), u64le(150_000n), u64le(25_000n), u32le(4096), u32le(4096), str("int4"), u32le(0), u32le(version), Uint8Array.of(active ? 1 : 0), zeros(8), Uint8Array.of(255));
}
const receiptKey = concat(Uint8Array.from(DISC.receiptKey), pubkeyBytes(authority), pubkeyBytes(nodeKey), zeros(8), Uint8Array.of(255));

function fakeRpc(byDisc: Record<string, Uint8Array[]>): JsonRpc {
  return {
    commitment: "confirmed",
    call: async (_m: string, params: unknown[]) => {
      const f = (params[1] as { filters: { memcmp: { offset: number; bytes: string } }[] }).filters[0]!.memcmp.bytes;
      const kind = Object.entries(DISC).find(([, d]) => f === encode(d))?.[0];
      return (kind ? byDisc[kind] ?? [] : []).map((d) => ({ pubkey: "x", account: { data: [toBase64(d), "base64"] } }));
    },
    // Every stake vault is a token account of the Circle mint.
    getMultipleAccounts: async (as: string[]) => as.map(() => ({ owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", lamports: 1, executable: false, data: concat(pubkeyBytes(CIRCLE), zeros(133)) })),
  } as unknown as JsonRpc;
}
const encode = (d: number[]) => encodeBase58(Uint8Array.from(d));

test("chain registry: a registered provider's status, receipt keys and newest active offer per catalogue model", async () => {
  const rpc = fakeRpc({ provider: [provider(0)], receiptKey: [receiptKey], offer: [offer(root, 1, true), offer(root, 2, true, 60_000n), offer(root, 3, false), offer("ab".repeat(32), 1, true)] });
  const [p] = await readRegistry(rpc, "84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE");
  assert.equal(p!.provider, authority);
  assert.equal(p!.name, "demo operator");
  assert.equal(p!.status, "registered");
  assert.equal(p!.stakeMicro, "10000000");
  assert.equal(p!.stakeMint, CIRCLE, "the stake mint is read from the stake vault");
  assert.deepEqual(p!.signers, [nodeKey]);
  // Version 2 is the newest active offer; the inactive v3 is left out. An offer for a file outside the catalogue is
  // kept under its fingerprint, and gets a name only once a node of this provider has published one.
  const file = "ab".repeat(32);
  const catalogue = { priceIn: "60000", priceOut: "150000", priceCached: "25000", version: 2, manifestRoot: root };
  const own = { priceIn: "50000", priceOut: "150000", priceCached: "25000", version: 1, manifestRoot: file };
  assert.deepEqual(p!.offers, { "qwen/qwen3-8b": catalogue, [`root:${file}`]: own });
  assert.deepEqual(namedOffers(p!.offers, []), { "qwen/qwen3-8b": catalogue });
  assert.deepEqual(namedOffers(p!.offers, [{ id: "ada/mine", root: file }]), { "qwen/qwen3-8b": catalogue, "ada/mine": own });
  assert.deepEqual(offerFor(p!.offers, "ada/mine", file), own);
  assert.equal(offerFor(p!.offers, "ada/mine", "cd".repeat(32)), undefined, "an offer prices one file only");
  assert.equal(offerFor(p!.offers, "qwen/qwen3-8b", "cd".repeat(32)), undefined);
});

test("chain registry: new registrations route on probation, suspended and exiting do not route", () => {
  assert.equal(gatewayStatus("registered"), "probation");
  assert.equal(gatewayStatus("probation"), "probation");
  assert.equal(gatewayStatus("active"), "active");
  assert.equal(gatewayStatus("suspended"), "suspended");
  assert.equal(gatewayStatus("exiting"), "suspended");
});
