/**
 * V3 and V4 on devnet, in phases (the claim window and the operator's signature come between them):
 *
 *   npx tsx test/e2e/devnet-proof.ts KEYS_DIR STATE_DIR v3        attestor anchors a score root, posts every leaf
 *   npx tsx test/e2e/devnet-proof.ts KEYS_DIR STATE_DIR claim     register a model, claim verifier attests cusp.json
 *   npx tsx test/e2e/devnet-proof.ts KEYS_DIR STATE_DIR usage     usage report over gateway traffic -> usage.json
 *        (the operator then runs: cusp-verifier fund-dev-vaults --operator-key K --usage STATE_DIR/usage.json)
 *   npx tsx test/e2e/devnet-proof.ts KEYS_DIR STATE_DIR finalize  after the claim window
 *   npx tsx test/e2e/devnet-proof.ts KEYS_DIR STATE_DIR withdraw  the developer withdraws exactly the funded share
 *
 * KEYS_DIR: attestor.json (an attestor slot), reviewer.json (the claim verifier), owner.json (pays rent; the developer).
 * Score and usage roots go to a proof epoch in the past (CUSP_PROOF_EPOCH, default 20000), so they never take the
 * anchor of a real day. Refusals are checked by simulation, which costs nothing.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { createAssociatedTokenAccountIdempotent, getAccount } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, sendAndConfirmTransaction, Transaction, type TransactionInstruction } from "@solana/web3.js";

import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { GatewayClient } from "../../src/api/client";
import { anchorScores, decodeStats } from "../../src/chain/anchor";
import { usageLeafFile } from "../../src/chain/fund";
import { assertNotMainnet, attestModelClaimIx, finalizeModelClaimIx, pdas, postScoreIx, readClaimState, registerModelIx, withdrawRoyaltyIx } from "../../src/chain/program";
import { checkClaim } from "../../src/claims/claim";
import { shareRows, usageTree } from "../../src/claims/usage";
import { dayEpoch } from "../../src/leaves";
import { providerCost } from "../../src/pricing";
import { Store } from "../../src/store";
import { Verifier } from "../../src/verifier";
import { claimFixture } from "../support/claim-fixture";
import { STUB_MANIFEST, STUB_MODEL, STUB_WORDS, stubTokenizer } from "../support/stub";
import { keyFor, OFFER, startTestGateway } from "../support/test-gateway";

const [keysDir, stateDir, phase] = process.argv.slice(2);
if (!keysDir || !stateDir || !phase) throw new Error("usage: devnet-proof.ts KEYS_DIR STATE_DIR v3|claim|usage|finalize|withdraw");
const RPC = process.env.CUSP_DEVNET_RPC ?? "https://api.devnet.solana.com";
const EPOCH = Number(process.env.CUSP_PROOF_EPOCH ?? 20000);
const PROOF_OFFER = { ...OFFER, priceIn: "20000000", priceOut: "60000000", priceCached: "10000000" };
const sha = (b: string) => createHash("sha256").update(b).digest("hex");
const load = (n: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(keysDir, n), "utf8")) as number[]));
const statePath = join(stateDir, "state.json");
const state: Record<string, any> = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : {};
const save = () => writeFileSync(statePath, JSON.stringify(state, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2));

async function refused(c: Connection, payer: Keypair, ix: TransactionInstruction): Promise<string | null> {
  const tx = new Transaction().add(ix);
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = (await c.getLatestBlockhash()).blockhash;
  tx.sign(payer);
  const r = await c.simulateTransaction(tx);
  return r.value.err ? (r.value.logs ?? []).find((l) => /Error Code|failed/.test(l)) ?? JSON.stringify(r.value.err) : null;
}

async function main() {
  mkdirSync(stateDir, { recursive: true });
  const c = new Connection(RPC, "confirmed");
  state.genesis = await assertNotMainnet(c);
  const cfg = await c.getAccountInfo(pdas.config(), "confirmed");
  if (!cfg) throw new Error("program config not initialized");
  const usdcMint = new PublicKey(cfg.data.subarray(8 + 32 * 8, 8 + 32 * 9));
  const attestor = load("attestor.json");
  const verifierKey = load("reviewer.json");
  const developer = load("owner.json");
  const send = (payer: Keypair, ix: TransactionInstruction, extra: Keypair[] = []) => sendAndConfirmTransaction(c, new Transaction().add(ix), [payer, ...extra], { commitment: "confirmed" });

  if (phase === "v3") {
    const store = new Store();
    const v = new Verifier({ gateway: new GatewayClient("http://unused.invalid"), keys: [], store, reference: {} as never, tokenizer: () => undefined, listedManifests: () => [] });
    const providers = ["good", "slow", "flaky"].map((n) => publicKeyOf(keyFor(`devnet proof ${n}`)));
    for (let i = 0; i < 300; i++) {
      const p = providers[i % 3]!;
      store.addOutcome(`o${i}`, { epoch: EPOCH, provider: p, manifestRoot: STUB_MANIFEST, kind: i % 5 === 0 ? "canary" : "organic", buyer: i % 5 === 0 ? null : `b${i % 11}`, spentMicro: 200_000n, ok: p === providers[2] ? i % 7 !== 0 : true, canaryPass: true, usageOk: true, ttftMs: p === providers[1] ? 2500 : 400, tps: p === providers[1] ? 12 : 60 });
    }
    const day = v.scoreDay(EPOCH);
    const r = await anchorScores(c, attestor, day, { uri: `cusp:scores:proof:${EPOCH}`, log: console.log });
    const onChain = [];
    for (const l of day.leaves) {
      const s = decodeStats(Buffer.from((await c.getAccountInfo(pdas.stats(new PublicKey(l.leaf.provider), l.leaf.manifestRoot), "confirmed"))!.data));
      assert.equal(s.scoreBps, l.leaf.scoreBps);
      onChain.push({ provider: l.leaf.provider, leafHash: l.hash, scoreBps: l.leaf.scoreBps, stats: s, proof: l.proof });
    }
    const l = day.leaves[0]!;
    const forged = await refused(c, attestor, postScoreIx({ payer: attestor.publicKey, epoch: EPOCH, leaf: { ...l.leaf, scoreBps: 10_000 }, proof: l.proof }));
    assert.ok(forged && /InvalidProof/.test(forged), `forged leaf: ${forged}`);
    state.v3 = { epoch: EPOCH, root: day.root, leavesHash: r.leavesHash, anchor: r.anchor, posted: r.posted, skipped: r.skipped, onChain, forgedRefused: forged };
  } else if (phase === "claim") {
    const manifestRoot = state.manifestRoot ?? sha(`cusp devnet v4 proof model ${Date.now()}`);
    state.manifestRoot = manifestRoot;
    const repo = "cusp-test/devnet-proof-model";
    const { hub, commit, weights } = claimFixture({ repo, payout: developer.publicKey.toBase58() });
    const claim = await checkClaim(hub, { manifestRoot, hfRepo: repo }, { repo, manifestRoot, weights }, { maxRoyaltyBps: 1000 });
    assert.ok(claim.ok);
    if (!(await c.getAccountInfo(pdas.model(manifestRoot), "confirmed"))) {
      state.register = await send(developer, registerModelIx({ payer: developer.publicKey, usdcMint, args: { manifestRoot, slug: "cusp-test/devnet-proof-model", hfRepo: repo, hfCommit: commit, weightsRoot: sha(`${repo} weights root`), licenceClass: 0, quantization: "int4", baseManifest: null } }));
    }
    state.attest = await send(verifierKey, attestModelClaimIx({ claimVerifier: verifierKey.publicKey, manifestRoot, payout: developer.publicKey, royaltyBps: claim.evidence.claim.royaltyBps, evidenceHash: claim.evidenceHash }));
    const st = await readClaimState(c, manifestRoot);
    assert.equal(st?.state, 1);
    const early = await refused(c, developer, finalizeModelClaimIx({ signer: developer.publicKey, manifestRoot }));
    assert.ok(early && /ChallengeWindowOpen/.test(early), `early finalize: ${early}`);
    state.claim = { evidence: claim.evidence, evidenceHash: claim.evidenceHash, onChain: st, earlyFinalizeRefused: early };
  } else if (phase === "usage") {
    const manifestRoot = state.manifestRoot as string;
    const gw = await startTestGateway({ providers: [{ provider: publicKeyOf(keyFor("devnet provider")), name: "p", nodeKey: keyFor("devnet node"), variant: "honest", manifestRoot: STUB_MANIFEST }], tokenizer: stubTokenizer(), verifierKeys: [publicKeyOf(keyFor("devnet verifier"))], offer: PROOF_OFFER });
    let records;
    try {
      const client = new GatewayClient(gw.url, keyFor("devnet verifier"));
      for (let i = 0; i < 8; i++) gw.keys.set(`buyer-${i}`, `independent-${i}`);
      gw.keys.set("canary", "verifier-canary");
      for (let i = 0; i < 24; i++) await client.chat(`buyer-${i % 8}`, { model: STUB_MODEL, messages: [{ role: "user", content: [0, 1, 2].map((j) => STUB_WORDS[(i * 5 + j) % STUB_WORDS.length]).join(" ") }], max_tokens: 64 });
      for (let i = 0; i < 4; i++) await client.chat("canary", { model: STUB_MODEL, messages: [{ role: "user", content: STUB_WORDS[i]! }], max_tokens: 32, temperature: 0 });
      records = (await client.feed("", 500)).records;
    } finally {
      await gw.close();
    }
    const rows = shareRows(records, dayEpoch(Date.now())).map((r) => ({ ...r, manifestRoot }));
    const usage = usageTree(rows, EPOCH, new Set([sha("verifier-canary")]));
    const independent = records.filter((r) => r.buyer !== sha("verifier-canary") && r.status === "ok");
    const price = { priceIn: BigInt(PROOF_OFFER.priceIn), priceOut: BigInt(PROOF_OFFER.priceOut), priceCached: BigInt(PROOF_OFFER.priceCached) };
    const costs = independent.map((r) => providerCost({ promptTokens: r.receipt!.receipt.promptTokens, completionTokens: r.receipt!.receipt.completionTokens, cachedTokens: r.receipt!.receipt.cachedTokens }, price));
    const expected = costs.reduce((a, x) => a + (x * 100n + 9_999n) / 10_000n, 0n);
    assert.equal(usage.entries[0]!.amountMicro, expected);
    const report = { epoch: usage.epoch, root: usage.root, totalMicro: usage.totalMicro.toString(), entries: usage.entries.map((e) => ({ ...e, amountMicro: e.amountMicro.toString() })) };
    writeFileSync(join(stateDir, "usage.json"), JSON.stringify(report, null, 2));
    state.usage = { ...report, leavesHash: usageLeafFile(report).hash, independentRequests: independent.length, canaryRequests: records.length - independent.length, providerCostMicro: costs.reduce((a, x) => a + x, 0n).toString(), expectedOnePercentMicro: expected.toString() };
  } else if (phase === "finalize") {
    state.finalize = await send(developer, finalizeModelClaimIx({ signer: developer.publicKey, manifestRoot: state.manifestRoot }));
    const st = await readClaimState(c, state.manifestRoot);
    assert.equal(st?.state, 3);
    state.claimed = st;
  } else if (phase === "withdraw") {
    const manifestRoot = state.manifestRoot as string;
    const owed = BigInt(state.usage.entries[0].amountMicro);
    const vault = await getAccount(c, pdas.devVaultUsdc(manifestRoot), "confirmed");
    assert.equal(vault.amount, owed, "the vault holds exactly the usage share");
    const dest = await createAssociatedTokenAccountIdempotent(c, developer, usdcMint, developer.publicKey);
    const before = (await getAccount(c, dest, "confirmed")).amount;
    state.withdraw = { signature: await send(developer, withdrawRoyaltyIx({ payout: developer.publicKey, usdcMint, manifestRoot, destination: dest, amountMicro: owed })) };
    const after = (await getAccount(c, dest, "confirmed")).amount;
    assert.equal(after - before, owed);
    const over = await refused(c, developer, withdrawRoyaltyIx({ payout: developer.publicKey, usdcMint, manifestRoot, destination: dest, amountMicro: 1n }));
    assert.ok(over, "nothing more can be withdrawn");
    state.withdraw = { ...state.withdraw, received: (after - before).toString(), owed: owed.toString(), overdrawRefused: over };
  } else throw new Error(`unknown phase ${phase}`);
  state[`${phase}At`] = new Date().toISOString();
  save();
  console.log(JSON.stringify(state[phase === "finalize" ? "claimed" : phase] ?? state, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2));
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
