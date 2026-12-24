/**
 * V3 and V4 on the CUSP program v2: a score root anchored and every leaf posted (and a forged one refused), then a
 * model claimed through cusp.json evidence, its vault funded from a usage root built from gateway traffic, and the
 * developer withdrawing exactly that share.
 *
 *   npx tsx test/e2e/chain-proof.ts                      a throwaway local validator with protocol/target/deploy/cusp.so
 *   npx tsx test/e2e/chain-proof.ts --devnet KEYS_DIR    devnet; KEYS_DIR/verifier.json must hold the attestor,
 *                                                        claim-verifier and operator roles (nothing is airdropped)
 *   CUSP_CHAIN_OUT=FILE                                  evidence JSON
 *
 * The program refuses an anchor for an epoch that has not ended, so the traffic of today is booked as yesterday's
 * usage on the local run (`--devnet` uses yesterday's real records once the api feed exists). The local run sets a
 * zero claim window; devnet's is the program config's.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createAssociatedTokenAccountIdempotent, createMint, getAccount, mintTo } from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, sendAndConfirmTransaction, Transaction, type TransactionInstruction } from "@solana/web3.js";

import { gitBlobId, HubClient } from "@cusp/gateway/src/registry/hub";
import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { GatewayClient } from "../../src/api/client";
import { anchorScores, decodeStats } from "../../src/chain/anchor";
import { anchorEpochIx, AnchorKind, assertNotMainnet, attestModelClaimIx, CUSP_PROGRAM_V2, finalizeModelClaimIx, fundDevVaultsIx, initConfigIx, pdas, postScoreIx, readClaimState, registerModelIx, withdrawRoyaltyIx } from "../../src/chain/program";
import { checkClaim } from "../../src/claims/claim";
import { shareRows, usageTree } from "../../src/claims/usage";
import { dayEpoch } from "../../src/leaves";
import { Store } from "../../src/store";
import { Verifier } from "../../src/verifier";
import { providerCost } from "../../src/pricing";
import { STUB_MANIFEST, STUB_MODEL, STUB_WORDS, stubTokenizer } from "../support/stub";
import { keyFor, OFFER, startTestGateway } from "../support/test-gateway";

const SO = join(dirname(fileURLToPath(import.meta.url)), "../../../protocol/target/deploy/cusp.so");
const PORT = Number(process.env.CUSP_CHAIN_PORT ?? 28899);
/** A frontier-priced offer ($20 in, $60 out per million tokens), so the 1% share is not lost to per-request rounding. */
const PROOF_OFFER = { ...OFFER, priceIn: "20000000", priceOut: "60000000", priceCached: "10000000" };
const sha = (b: string | Uint8Array) => createHash("sha256").update(b).digest("hex");

async function send(c: Connection, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = []): Promise<string> {
  return sendAndConfirmTransaction(c, new Transaction().add(...ixs), [payer, ...signers], { commitment: "confirmed" });
}

async function main() {
  const args = process.argv.slice(2);
  const devnetKeys = args[0] === "--devnet" ? args[1] : undefined;
  const out: Record<string, unknown> = { startedAt: new Date().toISOString(), program: CUSP_PROGRAM_V2.toBase58() };
  let validator: ChildProcess | null = null;
  const dir = mkdtempSync(join(tmpdir(), "cusp-chain-"));
  const load = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(f, "utf8")) as number[]));
  const verifierKey = devnetKeys ? load(join(devnetKeys, "verifier.json")) : Keypair.generate();
  const developer = devnetKeys ? load(join(devnetKeys, "developer.json")) : Keypair.generate();
  const rpc = devnetKeys ? (process.env.CUSP_DEVNET_RPC ?? "https://api.devnet.solana.com") : `http://127.0.0.1:${PORT}`;
  if (/mainnet/.test(rpc)) throw new Error("refusing a mainnet RPC");
  try {
    if (!devnetKeys) {
      writeFileSync(join(dir, "admin.json"), JSON.stringify([...verifierKey.secretKey]));
      validator = spawn("solana-test-validator", ["--reset", "--quiet", "--ledger", join(dir, "ledger"), "--rpc-port", String(PORT), "--faucet-port", String(PORT + 1001), "--gossip-port", String(PORT - 799), "--dynamic-port-range", `${PORT - 798}-${PORT - 500}`, "--upgradeable-program", CUSP_PROGRAM_V2.toBase58(), SO, join(dir, "admin.json")], { stdio: "ignore" });
    }
    const c = new Connection(rpc, { commitment: "confirmed", wsEndpoint: devnetKeys ? undefined : `ws://127.0.0.1:${PORT + 1}` });
    for (let i = 0; ; i++) {
      try {
        out.genesis = await assertNotMainnet(c);
        break;
      } catch (e) {
        if (i > 60 || /refusing/.test(String(e))) throw e;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    out.cluster = devnetKeys ? "devnet" : "localnet";
    if (!devnetKeys) {
      for (const k of [verifierKey, developer]) await c.confirmTransaction(await c.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL), "confirmed");
    }
    // Localnet: CUSP test USDC and a config whose roles are all the verifier's key, with no claim window.
    let usdcMint: PublicKey;
    if (!devnetKeys) {
      usdcMint = await createMint(c, verifierKey, verifierKey.publicKey, null, 6);
      await send(c, verifierKey, [initConfigIx({ authority: verifierKey.publicKey, admin: verifierKey.publicKey, operator: verifierKey.publicKey, attestors: [verifierKey.publicKey, PublicKey.default, PublicKey.default], claimVerifier: verifierKey.publicKey, pauser: verifierKey.publicKey, usdcMint, params: { feeBps: 200, devShareBps: 100, maxRoyaltyBps: 1000, minStake: 10_000_000n, unbondingSecs: 0, claimWindowSecs: 0, unclaimedSweepSecs: 2_592_000 } })]);
    } else {
      const cfg = await c.getAccountInfo(pdas.config(), "confirmed");
      if (!cfg) throw new Error("program config not initialized on devnet");
      usdcMint = new PublicKey(cfg.data.subarray(8 + 32 * 8, 8 + 32 * 9));
    }
    out.usdcMint = usdcMint.toBase58();
    const epoch = dayEpoch(Date.now()) - 1;

    // ---- V3: a score root from outcomes, anchored by the attestor; every leaf posted; a forged leaf refused.
    const store = new Store();
    const v = new Verifier({ gateway: new GatewayClient("http://unused.invalid"), keys: [], store, reference: {} as never, tokenizer: () => undefined, listedManifests: () => [] });
    const providers = ["good", "slow", "flaky"].map((n) => publicKeyOf(keyFor(`chain ${n}`)));
    for (let i = 0; i < 300; i++) {
      const p = providers[i % 3]!;
      store.addOutcome(`o${i}`, { epoch, provider: p, manifestRoot: STUB_MANIFEST, kind: i % 5 === 0 ? "canary" : "organic", buyer: i % 5 === 0 ? null : `b${i % 11}`, spentMicro: 200_000n, ok: p === providers[2] ? i % 7 !== 0 : true, canaryPass: true, usageOk: true, ttftMs: p === providers[1] ? 2500 : 400, tps: p === providers[1] ? 12 : 60 });
    }
    const day = v.scoreDay(epoch);
    const anchored = await anchorScores(c, verifierKey, day, { uri: `cusp:scores:${epoch}` });
    assert.equal(anchored.posted.length, day.leaves.length);
    const posted = [];
    for (const p of anchored.posted) {
      const stats = await c.getAccountInfo(pdas.stats(new PublicKey(p.provider), p.manifestRoot), "confirmed");
      assert.ok(stats, "stats account written");
      const s = decodeStats(Buffer.from(stats.data));
      assert.equal(s.scoreBps, p.scoreBps);
      assert.equal(s.epoch, epoch);
      posted.push({ ...p, onChain: s.scoreBps });
    }
    // Re-running is a no-op: the anchor is reused and every leaf is skipped.
    const again = await anchorScores(c, verifierKey, day, { uri: `cusp:scores:${epoch}` });
    assert.ok(again.anchor.reused && again.posted.length === 0 && again.skipped.length === day.leaves.length);
    // A different root for the same epoch is refused before anything is sent.
    await assert.rejects(anchorScores(c, verifierKey, { ...day, root: "00".repeat(32) }, { uri: "x" }), /immutable/);
    let forgedRefused = false;
    try {
      const l = day.leaves[0]!;
      await send(c, verifierKey, [postScoreIx({ payer: verifierKey.publicKey, epoch, leaf: { ...l.leaf, scoreBps: 10_000 }, proof: l.proof })]);
    } catch (e) {
      forgedRefused = /InvalidProof|custom program error/.test(String(e));
    }
    assert.ok(forgedRefused, "a forged leaf is refused");
    out.v3 = { epoch, root: day.root, leavesHash: anchored.leavesHash, anchor: anchored.anchor, posted, rerun: { reused: again.anchor.reused, skipped: again.skipped.length }, forgedRefused };

    // ---- V4: a model with cusp.json evidence, attested, finalized; its vault funded from a usage root; withdrawn.
    const manifestRoot = devnetKeys ? sha(`cusp v4 proof model ${Date.now()}`) : STUB_MANIFEST;
    const repo = "cusp-test/stub-8b";
    const weights = [{ path: "model.safetensors", sha256: sha("stub weights"), size: 1 }];
    const claimJson = JSON.stringify({ schema: "cusp.claim/1", payout: developer.publicKey.toBase58(), royalty_bps: 0 });
    const commit = "ab".repeat(20);
    const hub = new HubClient(((url: string) => {
      const u = new URL(url).pathname;
      if (u === `/api/models/${repo}/revision/main`) return Promise.resolve(Response.json({ id: repo, sha: commit }));
      if (u === `/api/models/${repo}/tree/${commit}`) return Promise.resolve(Response.json([{ type: "file", path: "cusp.json", oid: gitBlobId(new TextEncoder().encode(claimJson)), size: claimJson.length }, { type: "file", path: weights[0]!.path, oid: "00", size: 1, lfs: { oid: weights[0]!.sha256, size: 1 } }]));
      if (u === `/${repo}/resolve/${commit}/cusp.json`) return Promise.resolve(new Response(claimJson));
      return Promise.resolve(new Response("", { status: 404 }));
    }) as never, "https://hub.invalid");
    const claim = await checkClaim(hub, { manifestRoot, hfRepo: repo }, { repo, manifestRoot, weights }, { maxRoyaltyBps: 1000 });
    assert.ok(claim.ok);
    const reg = await send(c, verifierKey, [registerModelIx({ payer: verifierKey.publicKey, usdcMint, args: { manifestRoot, slug: "cusp-test/stub-8b", hfRepo: repo, hfCommit: commit, weightsRoot: sha("weights root"), licenceClass: 0, quantization: "int4", baseManifest: null } })]);
    const attest = await send(c, verifierKey, [attestModelClaimIx({ claimVerifier: verifierKey.publicKey, manifestRoot, payout: developer.publicKey, royaltyBps: claim.evidence.claim.royaltyBps, evidenceHash: claim.evidenceHash })]);
    const pending = await readClaimState(c, manifestRoot);
    assert.equal(pending?.state, 1);
    const finalize = await send(c, verifierKey, [finalizeModelClaimIx({ signer: verifierKey.publicKey, manifestRoot })]);
    assert.equal((await readClaimState(c, manifestRoot))?.state, 3);

    // Usage: independent buyers through the gateway; the verifier's own canary account excluded.
    const gw = await startTestGateway({ providers: [{ provider: publicKeyOf(keyFor("chain provider")), name: "p", nodeKey: keyFor("chain node"), variant: "honest", manifestRoot: STUB_MANIFEST }], tokenizer: stubTokenizer(), verifierKeys: [publicKeyOf(keyFor("chain verifier"))], offer: PROOF_OFFER });
    let records;
    try {
      const client = new GatewayClient(gw.url, keyFor("chain verifier"));
      for (let i = 0; i < 8; i++) gw.keys.set(`buyer-${i}`, `independent-${i}`);
      gw.keys.set("canary", "verifier-canary");
      for (let i = 0; i < 24; i++) await client.chat(`buyer-${i % 8}`, { model: STUB_MODEL, messages: [{ role: "user", content: [0, 1, 2].map((j) => STUB_WORDS[(i * 5 + j) % STUB_WORDS.length]).join(" ") }], max_tokens: 64 });
      for (let i = 0; i < 4; i++) await client.chat("canary", { model: STUB_MODEL, messages: [{ role: "user", content: STUB_WORDS[i]! }], max_tokens: 32, temperature: 0 });
      records = (await client.feed("", 500)).records;
    } finally {
      await gw.close();
    }
    const rows = shareRows(records, dayEpoch(Date.now())).map((r) => ({ ...r, manifestRoot }));
    const usage = usageTree(rows, epoch, new Set([sha("verifier-canary")]));
    assert.equal(usage.entries.length, 1);
    const owed = usage.entries[0]!.amountMicro;
    const source = await createAssociatedTokenAccountIdempotent(c, verifierKey, usdcMint, verifierKey.publicKey);
    if (!devnetKeys) await mintTo(c, verifierKey, usdcMint, source, verifierKey, 100_000_000n);
    const usageAnchor = await send(c, verifierKey, [anchorEpochIx({ poster: verifierKey.publicKey, kind: AnchorKind.Usage, epoch, root: usage.root, leavesHash: sha(JSON.stringify(usage.entries, (_k, x) => (typeof x === "bigint" ? x.toString() : x))), uri: `cusp:usage:${epoch}`, count: usage.entries.length })]);
    const fund = await send(c, verifierKey, [fundDevVaultsIx({ operator: verifierKey.publicKey, usdcMint, source, epoch, entries: [{ manifestRoot, amountMicro: owed }] })]);
    const dest = await createAssociatedTokenAccountIdempotent(c, developer, usdcMint, developer.publicKey);
    const before = (await getAccount(c, dest, "confirmed")).amount;
    const withdraw = await send(c, developer, [withdrawRoyaltyIx({ payout: developer.publicKey, usdcMint, manifestRoot, destination: dest, amountMicro: owed })]);
    const after = (await getAccount(c, dest, "confirmed")).amount;
    assert.equal(after - before, owed);
    let overdrawRefused = false;
    try {
      await send(c, developer, [withdrawRoyaltyIx({ payout: developer.publicKey, usdcMint, manifestRoot, destination: dest, amountMicro: 1n })]);
    } catch {
      overdrawRefused = true;
    }
    assert.ok(overdrawRefused, "nothing more than the share can be withdrawn");
    // Independent check: 1% of each independent request's provider cost, rounded up per request (spec section 6).
    const independent = records.filter((r) => r.buyer !== sha("verifier-canary") && r.status === "ok");
    const price = { priceIn: BigInt(PROOF_OFFER.priceIn), priceOut: BigInt(PROOF_OFFER.priceOut), priceCached: BigInt(PROOF_OFFER.priceCached) };
    const costs = independent.map((r) => providerCost({ promptTokens: r.receipt!.receipt.promptTokens, completionTokens: r.receipt!.receipt.completionTokens, cachedTokens: r.receipt!.receipt.cachedTokens }, price));
    const providerTotal = costs.reduce((a, x) => a + x, 0n);
    const expected = costs.reduce((a, x) => a + (x * 100n + 9_999n) / 10_000n, 0n);
    assert.equal(owed, expected, "the vault is funded with exactly 1% of each independent request");
    const independentSpend = independent.reduce((a, r) => a + BigInt(r.billedMicro), 0n);
    out.v4 = { manifestRoot, claim: { evidenceHash: claim.evidenceHash, evidence: claim.evidence, register: reg, attest, finalize }, usage: { epoch, root: usage.root, owedMicro: owed.toString(), requests: usage.entries[0]!.requests, independentRequests: independent.length, providerCostMicro: providerTotal.toString(), expectedOnePercentMicro: expected.toString(), independentBuyerSpendMicro: independentSpend.toString(), anchor: usageAnchor, fund }, withdraw: { signature: withdraw, received: (after - before).toString(), overdrawRefused } };
    out.ok = true;
    console.log(JSON.stringify(out, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2));
  } catch (e) {
    out.ok = false;
    out.error = String((e as Error).stack ?? e);
    throw e;
  } finally {
    validator?.kill("SIGINT");
    out.finishedAt = new Date().toISOString();
    if (process.env.CUSP_CHAIN_OUT) writeFileSync(process.env.CUSP_CHAIN_OUT, JSON.stringify(out, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2));
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
