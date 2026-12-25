/**
 * CUSP on the Solana Agent Registry (8004 on Solana), devnet or localnet only.
 *
 *   tsx src/agent-registry/cli.ts scenario --cluster localnet|devnet --rpc URL --keys DIR [--out FILE] [--logs FILE] [--airdrop]
 *   tsx src/agent-registry/cli.ts mirror-scores --cluster localnet|devnet --rpc URL --keys DIR --scores FILE --assets FILE
 *        [--endpoint URL] [--gateway URL] [--out FILE]
 *   CUSP_ADMIN_TOKEN=... tsx src/agent-registry/cli.ts mirror-referrals --cluster localnet|devnet --rpc URL --keys DIR
 *        --gateway URL [--public-url URL] [--endpoint URL]
 *   tsx src/agent-registry/cli.ts read --cluster localnet|devnet --rpc URL --asset ASSET --attestors K1,K2
 *        [--owner OWNER --receipt-signers R1,R2] [--provider CUSP_PROVIDER --save FILE]
 *
 * `scenario` registers a CUSP provider as an agent (card in metadata, a receipt key as the agent wallet), writes CUSP
 * outcomes as feedback from the attestor key, writes one open review from another key, revokes one attestation,
 * checks that the owner cannot review itself, recomputes every SEAL hash locally, reads identity and reputation
 * back, and prints the evidence (signatures, reading, lamports spent per write) as JSON. `--logs` also saves the
 * program logs of the feedback, open review and revocation transactions (the SDK's decoder tests use such a file).
 *
 * `scenario` also mirrors one leaf of the shared score vectors (verifier/test/score-vectors.json) as a
 * `cusp.score.v1` feedback, reads it back and checks the leaf against the vectors' score root.
 *
 * `mirror-scores` writes the day's scores (the file `cusp-verifier score --out` writes) as attestor feedback, one per
 * leaf whose provider has an 8004 agent in --assets ({ "<cusp provider>": "<asset>" }); DIR holds attestor.json.
 *
 * `mirror-referrals` writes one `cusp.referral` record on the referrer's entry for each counted referral the gateway
 * lists (GET /v1/referrals/records) that has none yet and whose referrer linked an entry, then tells the gateway its
 * signature. The entry must still belong to the referrer on chain. A record already on chain is reported, not written
 * again. --public-url: where the gateway serves outcome files, when the record's URI should point at one.
 *
 * `read` prints one agent's reading. With --owner and --receipt-signers (the provider's CUSP account, as read from
 * the CUSP program) it also runs the owner and agent-wallet checks; --save stores it under --provider in the file the
 * gateway serves at GET /cusp/agent-registry.
 *
 * DIR holds three throwaway keypairs in solana-keygen format: owner.json (the provider), attestor.json (CUSP's
 * attestor) and reviewer.json (anyone else). They are never generated inside the repository. `--airdrop` funds them
 * from the validator's faucet, localnet only. The client refuses mainnet by genesis hash.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { computeSealHash, createSealParams } from "8004-solana";
import { signingKeyFromSecret, signReceipt, sha256Hex, type ServeReceipt } from "@cusp/sdk";
import { CuspV2Pdas as CuspPdas } from "@cusp/sdk/program";
import { deliveryOutcome, outcomeHash, outcomeUri, type CuspOutcome, type NewFeedbackEvent, type ProviderCard } from "@cusp/sdk/agent-registry";

import { flags, need } from "../shared/http";
import { AgentRegistryClient, withRetry, type RegistryCluster } from "./client";
import { mirrorReferrals, type ReferralRecord } from "./referrals";
import { settlementOutcome } from "./outcomes";
import { saveReading } from "./readings";
import { leafProves, mirroredScores, scoreFeedback, type MirroredLeaf } from "./score";

const VECTORS = join(dirname(fileURLToPath(import.meta.url)), "../../../verifier/test/score-vectors.json");

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? Buffer.from(x).toString("hex") : x), 2);
const loadKey = (dir: string, name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as number[]));

function client(f: Record<string, string>): AgentRegistryClient {
  const cluster = need(f, "cluster") as RegistryCluster;
  if (cluster !== "devnet" && cluster !== "localnet") throw new Error("--cluster must be devnet or localnet");
  return new AgentRegistryClient({ cluster, rpcUrl: need(f, "rpc") });
}

/** Lamports a signature cost its fee payer, and what the account paid beyond the fee (rent for new accounts). */
async function cost(c: AgentRegistryClient, sig: string, payer: PublicKey) {
  const tx = await withRetry(() => c.connection.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }));
  if (!tx?.meta) return null;
  const i = tx.transaction.message.getAccountKeys().staticAccountKeys.findIndex((k) => k.equals(payer));
  const spent = i >= 0 ? tx.meta.preBalances[i] - tx.meta.postBalances[i] : null;
  return { fee: tx.meta.fee, spent, computeUnits: tx.meta.computeUnitsConsumed ?? null };
}

async function scenario(f: Record<string, string>) {
  const c = client(f);
  const genesis = await c.guard();
  const dir = need(f, "keys");
  const owner = loadKey(dir, "owner");
  const attestor = loadKey(dir, "attestor");
  const reviewer = loadKey(dir, "reviewer");
  if (f.airdrop !== undefined) {
    if (c.opts.cluster !== "localnet") throw new Error("--airdrop is for localnet only");
    for (const k of [owner, attestor, reviewer]) {
      const sig = await c.connection.requestAirdrop(k.publicKey, 2 * LAMPORTS_PER_SOL);
      await c.connection.confirmTransaction(sig, "confirmed");
    }
  }
  const balance = async (k: Keypair) => c.connection.getBalance(k.publicKey, "confirmed");
  const before = { owner: await balance(owner), attestor: await balance(attestor), reviewer: await balance(reviewer) };

  // The provider: its CUSP account address (PDA of its owner key) and a receipt key it signs serve receipts with.
  const receiptKey = Keypair.generate();
  const cuspProvider = new CuspPdas().provider(owner.publicKey).toBase58();
  const endpoint = "https://provider.cusp.invalid/v1";
  const card: ProviderCard = { cuspProvider, endpoint, models: ["meta-llama/Llama-3.1-8B-Instruct", "Qwen/Qwen2.5-7B-Instruct"], lanes: ["spot", "block"], tier: "T1" };
  const agentUri = "https://provider.cusp.invalid/.well-known/agent-registration.json";

  const registered = await c.registerProvider(owner, card, agentUri, receiptKey);
  const asset = registered.asset;

  // Outcomes. The delivery outcome comes from real signed receipts checked against the receipt key; one receipt
  // signed by a key the provider never registered is rejected and not counted. The settlement and miss outcomes are
  // shaped from the settler's and the program's records; their transaction signatures are labelled synthetic because
  // this validator runs no payment-channels or CUSP program.
  const now = Math.floor(Date.now() / 1000);
  const rkey = signingKeyFromSecret(receiptKey.secretKey);
  const stranger = signingKeyFromSecret(Keypair.generate().secretKey);
  const receipt = (i: number, tokens: number): ServeReceipt => ({
    provider: cuspProvider,
    signer: rkey.publicKey.toBase58(),
    block: null,
    channel: null,
    model: card.models[0],
    weightsHash: sha256Hex("weights"),
    requestHash: sha256Hex(`request ${i}`),
    responseHash: sha256Hex(`response ${i}`),
    promptTokens: tokens / 2,
    completionTokens: tokens / 2,
    totalTokens: tokens,
    latencyMs: 400,
    servedAt: now - 60 + i,
    nonce: sha256Hex(`nonce ${i}`).slice(0, 16),
  });
  const forged = signReceipt(stranger, { ...receipt(9, 5000), signer: stranger.publicKey.toBase58() });
  const delivery = deliveryOutcome({
    lane: "spot",
    cuspProvider,
    from: now - 3600,
    to: now,
    tokensOwed: 12_000,
    receipts: [signReceipt(rkey, receipt(1, 6000)), signReceipt(rkey, receipt(2, 5000)), forged],
    expect: { receiptSigners: [receiptKey.publicKey] },
  });
  const settled = settlementOutcome(
    { at: Date.now(), kind: "settled", channel: Keypair.generate().publicKey.toBase58(), detail: { cumulative: "2750000", previouslySettled: "500000", signature: "synthetic-settle-0001" } },
    cuspProvider,
  );
  if (!settled) throw new Error("settlement outcome did not map");
  const miss: CuspOutcome = { kind: "miss", lane: "block", cuspProvider, block: Keypair.generate().publicKey.toBase58(), refund: "1200000", penalty: "300000", signature: "synthetic-report-miss-0001", at: now };
  const outcomes = [delivery.outcome, settled, miss];

  const written = [];
  for (const o of outcomes) written.push({ outcome: o, outcomeHash: outcomeHash(o), ...(await c.writeOutcome(attestor, asset, o, endpoint)) });

  // A score mirrored from the verifier's tree: the shared vectors' first leaf, checkable against their root.
  const vectors = JSON.parse(readFileSync(VECTORS, "utf8")) as { scoreTree: { root: string; leaves: MirroredLeaf[] } };
  const scoreLeaf = vectors.scoreTree.leaves[0]!;
  if (!leafProves(scoreLeaf, vectors.scoreTree.root)) throw new Error("the vector leaf does not prove against the vector root");
  const scoreWritten = await c.writePlan(attestor, asset, scoreFeedback(scoreLeaf, endpoint));

  // One attestation written and then revoked, to show revocation is honoured on read.
  const extra = deliveryOutcome({ lane: "block", cuspProvider, from: now - 7200, to: now - 3600, tokensOwed: 1000, receipts: [signReceipt(rkey, receipt(3, 1000))], expect: { receiptSigners: [receiptKey.publicKey] } });
  const toRevoke = await c.writeOutcome(attestor, asset, extra.outcome, endpoint);

  // An open review from a key that is not CUSP's: on chain and counted by ATOM, but not a CUSP attestation.
  const open = (await c.sdk(reviewer).giveFeedback(new PublicKey(asset), { value: "4", score: 80, tag1: "starred" })) as { signature: string; success: boolean; error?: string };
  if (!open.success) throw new Error(`open review failed: ${open.error}`);

  // The owner reviewing itself must fail on chain.
  let selfReview: { refused: boolean; error: string };
  try {
    const r = (await c.sdk(owner).giveFeedback(new PublicKey(asset), { value: "100", score: 100, tag1: "starred" })) as { success: boolean; error?: string };
    selfReview = { refused: !r.success, error: r.error ?? "" };
  } catch (e) {
    selfReview = { refused: true, error: (e as Error).message.split("\n")[0] };
  }

  // Revoke by SEAL hash, read from the event the registry emitted.
  const evs = await c.events(asset);
  const revokeEv = evs.find((e): e is NewFeedbackEvent => e.kind === "feedback" && e.client === attestor.publicKey.toBase58() && e.feedbackUri === toRevoke.plan.feedbackUri);
  if (!revokeEv) throw new Error("could not find the feedback to revoke in the registry's events");
  const revoked = (await c.sdk(attestor).revokeFeedback(new PublicKey(asset), revokeEv.feedbackIndex, Buffer.from(revokeEv.sealHash, "hex"), { verifyFeedbackClient: false, waitForIndexerSync: false })) as { signature: string; success: boolean; error?: string };
  if (!revoked.success) throw new Error(`revoke failed: ${revoked.error}`);

  // Every attestation's on-chain SEAL hash must equal the one computed here from the outcome bytes.
  const events = await c.events(asset);
  const seal = [...written, { ...toRevoke, outcomeHash: outcomeHash(extra.outcome) }, { ...scoreWritten, outcomeHash: scoreLeaf.hash }].map((w) => {
    const p = w.plan;
    const local = computeSealHash(createSealParams(p.value, p.valueDecimals, p.score ?? null, p.tag1, p.tag2, p.endpoint, p.feedbackUri, Buffer.from(p.feedbackFileHash))).toString("hex");
    const onChain = events.find((e): e is NewFeedbackEvent => e.kind === "feedback" && e.feedbackUri === p.feedbackUri);
    return { outcomeHash: w.outcomeHash, signature: w.signature, feedbackIndex: onChain?.feedbackIndex ?? null, local, onChain: onChain?.sealHash ?? null, fileHashOnChain: onChain?.feedbackFileHash ?? null, matches: local === onChain?.sealHash };
  });

  const scores = mirroredScores(events, asset, [attestor.publicKey.toBase58()]);
  const scoreBack = scores.find((x) => x.leafHash === scoreLeaf.hash);
  const scoreMirror = { root: vectors.scoreTree.root, leaf: scoreLeaf.leaf, leafHash: scoreLeaf.hash, signature: scoreWritten.signature, readBack: scoreBack ?? null, provesAgainstRoot: leafProves(scoreLeaf, vectors.scoreTree.root) };
  if (!scoreBack || scoreBack.scoreBps !== (scoreLeaf.leaf as { scoreBps: number }).scoreBps || scoreBack.epoch !== (scoreLeaf.leaf as { epoch: number }).epoch) throw new Error("the mirrored score did not read back");

  const reading = await c.read(asset, [attestor.publicKey.toBase58()], { owner: owner.publicKey.toBase58(), receiptSigners: [receiptKey.publicKey.toBase58()] });

  const costs = {
    register: await cost(c, registered.signatures.register, owner.publicKey),
    metadata: await Promise.all(Object.entries(registered.signatures.metadata).map(async ([k, s]) => ({ key: k, ...(await cost(c, s, owner.publicKey)) }))),
    wallet: registered.signatures.wallet ? await cost(c, registered.signatures.wallet, owner.publicKey) : null,
    feedback: await Promise.all(written.map((w) => cost(c, w.signature, attestor.publicKey))),
    revoke: await cost(c, revoked.signature, attestor.publicKey),
    totals: {
      owner: before.owner - (await balance(owner)),
      attestor: before.attestor - (await balance(attestor)),
      reviewer: before.reviewer - (await balance(reviewer)),
    },
  };

  const evidence = {
    cluster: c.opts.cluster,
    genesis,
    rpc: c.opts.rpcUrl,
    programs: { registry: c.registryProgram, atom: c.atomProgram },
    keys: { owner: owner.publicKey.toBase58(), attestor: attestor.publicKey.toBase58(), reviewer: reviewer.publicKey.toBase58(), receiptKey: receiptKey.publicKey.toBase58() },
    card,
    agentUri,
    registered,
    receiptsRejected: delivery.rejected.map((r) => r.receipt.signer),
    written: written.map((w) => ({ kind: w.outcome.kind, outcomeHash: w.outcomeHash, signature: w.signature, tag1: w.plan.tag1, tag2: w.plan.tag2, value: w.plan.value, decimals: w.plan.valueDecimals, score: w.plan.score ?? null })),
    revoked: { signature: revoked.signature, feedbackIndex: revokeEv.feedbackIndex },
    openReview: open.signature,
    selfReview,
    scoreMirror,
    seal,
    reading,
    costs,
  };
  if (f.logs) {
    const logs: Record<string, string[]> = {};
    for (const sig of [...written.map((w) => w.signature), toRevoke.signature, open.signature, revoked.signature]) {
      const tx = await withRetry(() => c.connection.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }));
      logs[sig] = tx?.meta?.logMessages ?? [];
    }
    writeFileSync(f.logs, json({ cluster: c.opts.cluster, registry: c.registryProgram, asset, attestor: attestor.publicKey.toBase58(), reviewer: reviewer.publicKey.toBase58(), outcomes: written.map((w) => w.outcome), logs }) + "\n");
  }
  const text = json(evidence) + "\n";
  if (f.out) writeFileSync(f.out, text);
  process.stdout.write(text);
  if (!seal.every((s) => s.matches)) throw new Error("a SEAL hash did not match");
  if (!selfReview.refused) throw new Error("the registry accepted a self-review");
}

async function main() {
  const [cmd] = process.argv.slice(2);
  const f = flags(process.argv.slice(3));
  if (cmd === "scenario") return scenario(f);
  if (cmd === "mirror-scores") {
    const c = client(f);
    await c.guard();
    const attestor = loadKey(need(f, "keys"), "attestor");
    const day = JSON.parse(readFileSync(need(f, "scores"), "utf8")) as { epoch: number; root: string; leaves: (MirroredLeaf["leaf"] & { hash: string; proof: string[]; bytes?: string })[] };
    const assets = JSON.parse(readFileSync(need(f, "assets"), "utf8")) as Record<string, string>;
    const out = [];
    for (const l of day.leaves) {
      const asset = assets[l.provider];
      if (!asset) continue;
      const m: MirroredLeaf = { leaf: { provider: l.provider, manifestRoot: l.manifestRoot, epoch: l.epoch, scoreBps: l.scoreBps }, bytes: l.bytes ?? "", hash: l.hash, proof: l.proof };
      const w = await c.writePlan(attestor, asset, scoreFeedback(m, f.endpoint ?? "https://api.cusp.market/v1", f.gateway));
      out.push({ provider: l.provider, asset, epoch: l.epoch, scoreBps: l.scoreBps, leafHash: l.hash, signature: w.signature });
    }
    const text = json({ cluster: c.opts.cluster, epoch: day.epoch, root: day.root, attestor: attestor.publicKey.toBase58(), mirrored: out }) + "\n";
    if (f.out) writeFileSync(f.out, text);
    process.stdout.write(text);
    return;
  }
  if (cmd === "mirror-referrals") {
    const c = client(f);
    await c.guard();
    const token = process.env.CUSP_ADMIN_TOKEN;
    if (!token) throw new Error("CUSP_ADMIN_TOKEN is needed to tell the gateway about each record");
    const base = need(f, "gateway").replace(/\/$/, "");
    const call = async (path: string, body?: unknown) => {
      const r = await fetch(`${base}${path}`, body ? { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) } : {});
      if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
      return r.json();
    };
    const { data } = (await call("/v1/referrals/records")) as { data: ReferralRecord[] };
    const attestor = loadKey(need(f, "keys"), "attestor");
    const out = await mirrorReferrals(data, {
      attestor: attestor.publicKey.toBase58(),
      ownerOf: (asset) => c.ownerOf(asset),
      events: (asset) => c.events(asset),
      write: async (asset, outcome) => (await c.writeOutcome(attestor, asset, outcome, f.endpoint ?? "https://api.cusp.fi/v1", f["public-url"])).signature,
      uri: (outcome) => outcomeUri(outcome, f["public-url"]),
      // The gateway checks the signature on chain itself, and may see it a little later.
      report: (body) => withRetry(() => call("/v1/admin/referrals/records", body).catch((e: Error) => Promise.reject(/not_confirmed/.test(e.message) ? new Error(`429 ${e.message}`) : e))),
    });
    process.stdout.write(json({ cluster: c.opts.cluster, attestor: attestor.publicKey.toBase58(), records: out }) + "\n");
    return;
  }
  if (cmd === "read") {
    const provider = f.owner ? { owner: f.owner, receiptSigners: (f["receipt-signers"] ?? "").split(",").filter(Boolean) } : undefined;
    const reading = await client(f).read(need(f, "asset"), need(f, "attestors").split(","), provider);
    if (f.save) saveReading(f.save, need(f, "provider"), reading);
    process.stdout.write(json(reading) + "\n");
    return;
  }
  process.stderr.write("usage: cli.ts scenario|mirror-scores|mirror-referrals|read ... (see the header of src/agent-registry/cli.ts)\n");
  process.exit(2);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
