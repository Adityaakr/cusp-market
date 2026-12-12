/**
 * The full CUSP cycle on a local validator, through real services: three provider nodes behind the gateway, buyers
 * using the OpenAI SDK, the verification service, and every on-chain step. Run it with scripts/e2e.sh, which starts
 * the validator and deploys the program first.
 *
 *   1. Launch ceremony as on mainnet: a front-run init is refused, the upgrade authority initializes the config with
 *      governance on a multisig stand-in, then hands the upgrade authority to it; local USDC; a verified model with a
 *      developer funding route
 *   2. Three bonded providers: Atlas (honest), Borealis (goes down), Cirrus (serves a cheaper model); each registers
 *      the hash of an off-chain manifest (endpoints, receipt keys) and the gateway routes only by a matching one
 *   3. One block each, sealed bids, a late reveal that fails, uniform-price clearing, claims minted
 *   4. Alice's agent redeems through the gateway with the OpenAI SDK; every response carries a verified receipt
 *   5. Vouchers settle on chain in one settle_batch, escrow releases to Atlas
 *   6. M0 safety checks: forged and replayed requests get 401; bad requests and provider 400s record no miss; a
 *      restarted session resumes from its own voucher; concurrent requests on one channel are serialized
 *   7. Alice resells her unused claims to Bob
 *   8. Bob's 25 s generation is served with no miss; then Borealis goes down: Bob's requests are recorded as misses
 *      and fail over to Atlas; the attestor records its availability, which decides how much of the escrow for
 *      expired claims Borealis gets
 *   9. Cirrus substitutes a cheaper model and inflates token counts: spot checks catch the model, the meter flags
 *      the tokens and bills the gateway's lower count
 *  10. Emergency pause drill: the guardian pauses (72 h at most, no extension), new positions are refused, exits
 *      still work, governance unpauses; block clocks stop while it holds
 *  11. Window ends: a voucher delivered past grace raises an alert (never marked settled); blocks settle, Borealis
 *      is slashed, Bob claims refund plus penalty and redeems the escrow held for his expired claims; fees are
 *      swept; providers and the developer pull their earnings, the treasury pays the fee recipient, block accounts
 *      close; Score and Curve printed
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { writeFileSync } from "node:fs";

import OpenAI from "openai";

import {
  buildManifest,
  Connection,
  createCuspClient,
  CuspGatewaySession,
  CuspTxError,
  defaultConfigParams,
  deliveryMonth,
  formatDeliveryMonth,
  formatPricePerM,
  formatTokens,
  formatUsdc,
  GatewayError,
  HEADERS,
  keypairWallet,
  manifestHash,
  newSigningKey,
  pricePerM,
  PublicKey,
  signRequest,
  signVoucher,
  usdc,
  type BlockView,
  type CuspClient,
  type Keypair,
  type ProviderView,
  type SealedBid,
} from "@cusp/sdk";
import { airdrop, createLocalUsdc, loadOrCreateKeypair, mintLocalUsdc } from "@cusp/sdk/node";

import { flags, jsonSafe, need, sleep } from "../shared/http";
import { GATEWAY_DIR, spawnService, stopService, waitHttp } from "../shared/procs";
import { stubWeightsHash } from "../shared/stub-llm";

const f = flags();
const rpc = f.rpc ?? process.env.CUSP_RPC ?? "http://127.0.0.1:18899";
const runDir = need(f, "run-dir", "CUSP_RUN_DIR");
const adminPath = need(f, "admin", "CUSP_ADMIN_KEY");
const gwPort = Number(f["gateway-port"] ?? 18080);
const stubBase = Number(f["stub-port"] ?? 18101);
const nodeBase = Number(f["node-port"] ?? 18201);
const gw = `http://127.0.0.1:${gwPort}`;

const DEPLOY_SCRIPT = join(GATEWAY_DIR, "..", "scripts", "deploy.sh");
const MODEL = "cusp-stub/llama-3.1-8b-instruct";
const WEIGHTS = "llama-3.1-8b-instruct";
const CHEAP_WEIGHTS = "llama-3.2-1b-instruct";
const COMMIT_SECS = 12;
const REVEAL_SECS = 10;
const WINDOW_SECS = 150;
const GRACE_SECS = 5;

const connection = new Connection(rpc, "confirmed");
const keyDir = join(runDir, "keys");
const logDir = join(runDir, "logs");
const key = (name: string) => loadOrCreateKeypair(join(keyDir, `${name}.json`));
const clientOf = (kp: Keypair): CuspClient => createCuspClient({ connection, wallet: keypairWallet(kp) });
const reader = createCuspClient({ connection });

// ---------------------------------------------------------------- output

let stepNo = 0;
const t0 = Date.now();
function step(title: string) {
  stepNo++;
  const el = ((Date.now() - t0) / 1000).toFixed(0).padStart(3);
  console.log(`\n${el}s  ${String(stepNo).padStart(2)}. ${title}\n${"─".repeat(78)}`);
}
const line = (s: string) => console.log(`       ${s}`);
const ok = (s: string) => console.log(`     ✓ ${s}`);
const short = (k: PublicKey | string) => {
  const s = typeof k === "string" ? k : k.toBase58();
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
};

const checks: { name: string; ok: boolean; detail: string }[] = [];
function expect(name: string, cond: boolean, detail = "") {
  checks.push({ name, ok: cond, detail });
  console.log(`     ${cond ? "✓" : "✗"} ${name}${detail ? `: ${detail}` : ""}`);
}

function table(rows: Record<string, string | number>[]) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c]).length)));
  const fmt = (vals: string[]) => "       " + vals.map((v, i) => (i === 0 ? v.padEnd(w[i]) : v.padStart(w[i]))).join("  ");
  console.log(fmt(cols));
  console.log("       " + w.map((n) => "─".repeat(n)).join("  "));
  for (const r of rows) console.log(fmt(cols.map((c) => String(r[c]))));
}

/** Wait until a block's own clock (chain time less protocol halts since it was listed) reaches `t`. */
async function waitBlock(block: PublicKey, t: number, why: string) {
  const b = (await reader.getBlock(block))!;
  let now = await reader.blockTime(b);
  if (now >= t) return;
  line(`waiting ${t - now}s on the block clock for ${why}…`);
  while (now < t) {
    await sleep(500);
    now = await reader.blockTime(b);
  }
}

async function waitChain(t: number, why: string) {
  let now = await reader.chainTime();
  if (now >= t) return;
  line(`waiting ${t - now}s on the chain clock for ${why}…`);
  while (now < t) {
    await sleep(500);
    now = await reader.chainTime();
  }
}

// ---------------------------------------------------------------- run

async function main() {
  console.log(`CUSP end-to-end cycle on ${rpc}\nprogram ${reader.programId.toBase58()}, run dir ${runDir}`);
  console.log(`models are served by a LABELED STUB model server (deterministic text, not an LLM); everything else is real.`);

  step("Actors, SOL and local test USDC");
  // The deployer: initial upgrade authority, so the only key that can initialize the config.
  const admin = loadOrCreateKeypair(adminPath);
  // Local stand-ins for production keys: governance is a Squads vault on mainnet, the others are separate keys.
  const governance = key("governance-multisig");
  const guardian = key("guardian");
  const emergency = key("emergency");
  const feeRecipient = key("fee-recipient");
  const frontRunner = key("front-runner");
  const attestor = key("attestor");
  const relayer = key("relayer");
  const developer = key("model-developer");
  const names = ["atlas", "borealis", "cirrus"] as const;
  const prov = Object.fromEntries(names.map((n) => [n, { authority: key(`${n}-authority`), receipt: key(`${n}-receipt`) }])) as Record<(typeof names)[number], { authority: Keypair; receipt: Keypair }>;
  const alice = key("alice");
  const bob = key("bob");
  const carol = key("carol");
  const dave = key("dave");
  const everyone = [governance, guardian, frontRunner, attestor, relayer, developer, alice, bob, carol, dave, ...names.flatMap((n) => [prov[n].authority])];
  for (const k of everyone) await airdrop(connection, k.publicKey, 10);
  const usdcMint = await createLocalUsdc(connection, admin);
  for (const n of names) await mintLocalUsdc(connection, admin, usdcMint, prov[n].authority.publicKey, usdc(100));
  for (const b of [alice, bob, carol, dave]) await mintLocalUsdc(connection, admin, usdcMint, b.publicKey, usdc(50));
  for (const k of [developer, relayer, feeRecipient]) await mintLocalUsdc(connection, admin, usdcMint, k.publicKey, 0n);
  ok(`${everyone.length} wallets funded; local USDC mint ${short(usdcMint)} (a test mint, not real USDC)`);

  step("Launch ceremony: config initialized by the upgrade authority, then governance takes the upgrade authority");
  const adminC = clientOf(admin);
  const govC = clientOf(governance);
  const roles = { guardian: guardian.publicKey, attestor: attestor.publicKey, feeRecipient: feeRecipient.publicKey, emergency: emergency.publicKey };
  const params = defaultConfigParams({ minProviderBond: usdc(10), minBidDeposit: usdc(1), channelDisputeSecs: 5, settleGraceSecs: GRACE_SECS, clearGraceSecs: 120, expiryClaimSecs: 60 });
  expect("deployer is the upgrade authority after deploy", (await reader.programUpgradeAuthority())?.equals(admin.publicKey) ?? false, short(admin.publicKey));
  try {
    await clientOf(frontRunner).initConfig({ usdcMint, admin: frontRunner.publicKey, roles, params });
    expect("front-run init refused", false, "a stranger initialized the config");
  } catch (e) {
    expect("front-run init refused", e instanceof CuspTxError && e.code === "NotUpgradeAuthority", (e as CuspTxError).code ?? (e as Error).message);
  }
  await adminC.initConfig({ usdcMint, admin: governance.publicKey, roles, params });
  const cfg = await reader.getConfig();
  ok(`config ${short(cfg.address)}: admin ${short(cfg.admin)} (multisig stand-in), guardian ${short(cfg.guardian)}, emergency ${short(cfg.emergency)}, fee recipient ${short(cfg.feeRecipient)}, attestor ${short(cfg.attestor)}`);
  ok("5% primary fee, 1% resale, 30% advance, 35% bond, 50% penalty (bond covers the advance net of the fee plus a 10-point margin); settlement mint has 6 decimals");
  const handover = spawnSync("bash", [DEPLOY_SCRIPT, "set-upgrade-authority", "--url", rpc, "--authority", adminPath, "--new-authority", governance.publicKey.toBase58()], { encoding: "utf8" });
  if (handover.status !== 0) throw new Error(`set-upgrade-authority failed: ${handover.stderr || handover.stdout}`);
  const upgradeAuthority = await reader.programUpgradeAuthority();
  expect("upgrade authority handed to the multisig", upgradeAuthority?.equals(governance.publicKey) ?? false, `${short(upgradeAuthority ?? PublicKey.default)} via scripts/deploy.sh`);

  step("Model registry with a developer funding route (local feature)");
  const devC = clientOf(developer);
  const weightsHash = stubWeightsHash(WEIGHTS);
  const { model } = await devC.registerModel({ modelId: MODEL, weightsHash, developer: developer.publicKey, devShareBps: 2_000 });
  ok(`${MODEL} registered by its developer; reference weights ${weightsHash.slice(0, 16)}…`);
  await govC.verifyModel(model, true);
  ok(`governance verified the developer route: 20% of every primary and resale fee on this model accrues to ${short(developer.publicKey)}`);

  step("Services: stub models, provider nodes, gateway");
  const stubs = {
    // Atlas's deployment has a smaller context than the model's manifest, as a real deployment might: it answers 400.
    atlas: spawnService("stub-atlas", "src/stub-model.ts", ["--port", `${stubBase}`, "--model", MODEL, "--weights", WEIGHTS, "--latency-ms", "30", "--context", "1024"], logDir),
    // Borealis generates at 40 tok/s, so a 1,000-token answer takes 25 s.
    borealis: spawnService("stub-borealis", "src/stub-model.ts", ["--port", `${stubBase + 1}`, "--model", MODEL, "--weights", WEIGHTS, "--latency-ms", "60", "--tps", "40"], logDir),
    // Cirrus runs cheaper weights and over-reports prompt tokens by 200.
    cirrus: spawnService("stub-cirrus", "src/stub-model.ts", ["--port", `${stubBase + 2}`, "--model", MODEL, "--weights", CHEAP_WEIGHTS, "--latency-ms", "10", "--inflate-usage", "200"], logDir),
  };
  const nodes = Object.fromEntries(
    names.map((n, i) => [
      n,
      spawnService(
        `node-${n}`,
        "src/provider-node.ts",
        [
          "--port",
          `${nodeBase + i}`,
          "--backend",
          `http://127.0.0.1:${stubBase + i}`,
          "--provider",
          reader.pdas.provider(prov[n].authority.publicKey).toBase58(),
          "--receipt-key",
          join(keyDir, `${n}-receipt.json`),
          "--model",
          MODEL,
          // Every node claims the registered weights; Cirrus is lying.
          "--weights-hash",
          weightsHash,
        ],
        logDir,
      ),
    ]),
  ) as Record<(typeof names)[number], ReturnType<typeof spawnService>>;
  const gateway = spawnService(
    "gateway",
    "src/gateway.ts",
    ["--port", `${gwPort}`, "--cluster", "localnet", "--rpc", rpc, "--relayer", join(keyDir, "relayer.json"), "--attestor", join(keyDir, "attestor.json"), "--data", join(runDir, "gateway"), "--settle-ms", "2000", "--attest-ms", "2500"],
    logDir,
  );
  for (let i = 0; i < 3; i++) await waitHttp(`http://127.0.0.1:${stubBase + i}/health`);
  for (let i = 0; i < 3; i++) await waitHttp(`http://127.0.0.1:${nodeBase + i}/health`);
  await waitHttp(`${gw}/health`);
  ok(`stub models on :${stubBase}-${stubBase + 2} (Cirrus runs ${CHEAP_WEIGHTS} weights), provider nodes on :${nodeBase}-${nodeBase + 2}`);
  ok(`gateway on ${gw}/v1 (logs in ${logDir})`);

  step("Providers join by posting a USDC bond (no listing process)");
  const display = { atlas: "Atlas Compute", borealis: "Borealis GPU", cirrus: "Cirrus Cloud" } as const;
  const pc = Object.fromEntries(names.map((n) => [n, clientOf(prov[n].authority)])) as Record<(typeof names)[number], CuspClient>;
  for (const [i, n] of names.entries()) {
    // Endpoints stay off chain: the provider registers its manifest's hash and hands the manifest to the gateway.
    const manifest = buildManifest({ provider: prov[n].authority.publicKey, name: display[n], endpoints: [`http://127.0.0.1:${nodeBase + i}`], receiptSigners: [prov[n].receipt.publicKey], statementSigner: prov[n].authority.publicKey });
    const r = await pc[n].registerProvider({ name: display[n], manifestHash: manifestHash(manifest), receiptSigners: [prov[n].receipt.publicKey], bond: usdc(40) });
    const posted = await fetch(`${gw}/cusp/manifests`, { method: "POST", body: JSON.stringify(manifest) });
    if (!posted.ok) throw new Error(`gateway refused ${n}'s manifest: ${await posted.text()}`);
    ok(`${display[n].padEnd(14)} provider ${short(r.provider)}, bond ${formatUsdc(usdc(40))}, receipt key ${short(prov[n].receipt.publicKey)}, manifest ${Buffer.from(manifestHash(manifest)).toString("hex").slice(0, 12)}…`);
    if (n === "atlas") {
      const forged = await fetch(`${gw}/cusp/manifests`, { method: "POST", body: JSON.stringify({ ...manifest, endpoints: ["http://127.0.0.1:9"] }) });
      expect("a manifest that does not match the chain is refused", forged.status === 422, `HTTP ${forged.status}`);
    }
  }

  step("Each provider lists a block: sealed uniform-price auction");
  const now = await reader.chainTime();
  const sched = { commitEnd: now + COMMIT_SECS, revealEnd: now + COMMIT_SECS + REVEAL_SECS, windowStart: now + COMMIT_SECS + REVEAL_SECS, windowEnd: now + COMMIT_SECS + REVEAL_SECS + WINDOW_SECS };
  const month = deliveryMonth(new Date((now + 32 * 86_400) * 1000));
  const spec = { atlas: { qty: 12_000n, reserve: "0.25" }, borealis: { qty: 6_000n, reserve: "0.25" }, cirrus: { qty: 6_000n, reserve: "0.20" } } as const;
  const blocks = {} as Record<(typeof names)[number], PublicKey>;
  for (const n of names) {
    const r = await pc[n].listBlock({ model, quantity: spec[n].qty, reservePrice: pricePerM(spec[n].reserve), minTpm: 20_000n, deliveryMonth: month, ...sched });
    blocks[n] = r.block;
    ok(`${display[n].padEnd(14)} block ${short(r.block)}: ${formatTokens(spec[n].qty)} of ${MODEL}, reserve ${formatPricePerM(pricePerM(spec[n].reserve))}, ${formatDeliveryMonth(month)}`);
  }
  line(`commit for ${COMMIT_SECS}s, reveal for ${REVEAL_SECS}s, then a ${WINDOW_SECS}s delivery window (a month, compressed)`);

  step("Sealed bids: commitments and USDC deposits only");
  const ac = clientOf(alice);
  const bc = clientOf(bob);
  const cc = clientOf(carol);
  const dc = clientOf(dave);
  const bids: { who: string; c: CuspClient; sealed: SealedBid; late?: boolean }[] = [];
  const bid = async (who: string, c: CuspClient, block: PublicKey, price: string, qty: bigint, late = false) => {
    const r = await c.commitBid({ block, price: pricePerM(price), qty });
    bids.push({ who, c, sealed: r.sealed, late });
    ok(`${who.padEnd(6)} committed ${r.sealed.commitment.slice(0, 16)}… with ${formatUsdc(BigInt(r.sealed.deposit))} deposited (price and size hidden)`);
  };
  await bid("alice", ac, blocks.atlas, "0.32", 8_000n);
  await bid("carol", cc, blocks.atlas, "0.30", 6_000n);
  await bid("dave", dc, blocks.atlas, "0.35", 3_000n, true);
  await bid("bob", bc, blocks.borealis, "0.28", 6_000n);
  await bid("carol", cc, blocks.cirrus, "0.22", 6_000n);

  step("Reveal phase");
  await waitChain(sched.commitEnd, "the reveal phase");
  for (const b of bids.filter((x) => !x.late)) {
    await b.c.revealBid(b.sealed);
    ok(`${b.who.padEnd(6)} revealed ${formatTokens(BigInt(b.sealed.qty))} at ${formatPricePerM(BigInt(b.sealed.price))}`);
  }
  await waitChain(sched.revealEnd, "the reveal phase to close");
  const late = bids.find((x) => x.late)!;
  try {
    await late.c.revealBid(late.sealed);
    expect("late reveal rejected", false, "dave's late reveal was accepted");
  } catch (e) {
    expect("late reveal rejected", e instanceof CuspTxError && e.code === "RevealClosed", `dave revealed after the deadline: ${(e as CuspTxError).code ?? (e as Error).message}`);
  }

  step("Clearing: one uniform price per block, 30% advance credited at sale");
  const earned = async (n: (typeof names)[number]) => (await reader.getProvider(prov[n].authority.publicKey))!.earned;
  const before = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await earned(n)]))) as Record<string, bigint>;
  for (const n of names) await adminC.clearAuction(blocks[n]);
  for (const n of names) {
    const b = (await reader.getBlock(blocks[n]))!;
    const got = (await earned(n)) - before[n];
    ok(`${display[n].padEnd(14)} cleared at ${formatPricePerM(b.clearingPrice)}, sold ${formatTokens(b.sold)}, proceeds ${formatUsdc(b.proceeds)}; advance ${formatUsdc(b.advancePaid)} less fee ${formatUsdc(b.feePaid)} = ${formatUsdc(got)} credited to the provider's vault`);
  }
  const atlasBlock = (await reader.getBlock(blocks.atlas))!;
  expect("Atlas clears at the marginal bid", atlasBlock.clearingPrice === pricePerM("0.30"), formatPricePerM(atlasBlock.clearingPrice));
  const book = await reader.getBook(blocks.atlas);
  for (const e of book) line(`book: ${short(e.bidder)} bid ${formatPricePerM(e.price)} for ${formatTokens(e.qty)} -> allocated ${formatTokens(e.alloc)}`);

  step("Bid settlement: claims minted as SPL tokens, unused deposits refunded");
  const settleBids: [PublicKey, Keypair][] = [
    [blocks.atlas, alice],
    [blocks.atlas, carol],
    [blocks.atlas, dave],
    [blocks.borealis, bob],
    [blocks.cirrus, carol],
  ];
  for (const [blk, who] of settleBids) await adminC.settleBid(blk, who.publicKey);
  const claimsOf = async (who: Keypair, blk: PublicKey) => reader.claimBalance(who.publicKey, blk);
  ok(`alice holds ${formatTokens(await claimsOf(alice, blocks.atlas))} of Atlas claims, carol ${formatTokens(await claimsOf(carol, blocks.atlas))}`);
  ok(`bob holds ${formatTokens(await claimsOf(bob, blocks.borealis))} of Borealis, carol ${formatTokens(await claimsOf(carol, blocks.cirrus))} of Cirrus`);
  expect("late bidder refunded in full", (await claimsOf(dave, blocks.atlas)) === 0n && (await reader.usdcBalance(dave.publicKey)) === usdc(50), `dave has ${formatUsdc(await reader.usdcBalance(dave.publicKey))}`);

  step("Alice's agent redeems through the gateway with the OpenAI SDK");
  const ka = newSigningKey();
  const { channel: aliceCh } = await ac.openChannel({ block: blocks.atlas, amount: 6_000n, signer: ka.publicKey });
  ok(`channel ${short(aliceCh)} holds 6,000 claims; vouchers are signed by the agent's session key ${short(ka.publicKey)}`);
  const aliceS = new CuspGatewaySession({ gatewayUrl: gw, owner: alice.publicKey, signer: ka, verifyWith: reader });
  const openai = new OpenAI({ baseURL: `${gw}/v1`, apiKey: "cusp-local", fetch: aliceS.fetch });
  const listed = await openai.models.list();
  ok(`GET /v1/models: ${listed.data.map((m) => m.id).join(", ")}`);
  for (let i = 0; i < 10; i++) {
    const r = await openai.chat.completions.create({ model: MODEL, messages: [{ role: "user", content: `Agent task ${i}: price a 30-day block of inference.` }], max_tokens: 400 });
    if (i === 0) line(`first reply: "${r.choices[0].message.content?.split(" ").slice(0, 10).join(" ")} …" (${r.usage?.total_tokens} tokens)`);
  }
  const firstReceipt = aliceS.receipts[0];
  line(`receipt: provider ${short(firstReceipt.receipt.provider)}, model ${firstReceipt.receipt.model}, weights ${firstReceipt.receipt.weightsHash.slice(0, 12)}…, signed by ${short(firstReceipt.receipt.signer)}`);
  expect("every response carried a valid provider-signed receipt", aliceS.receipts.length === 10, `${aliceS.receipts.length} receipts checked against the chain`);
  const aliceOwed = aliceS.owedOn(aliceCh.toBase58());
  ok(`metered ${formatTokens(aliceOwed)}; the session signed one cumulative voucher per response`);

  step("Gateway settles the vouchers on chain with settle_batch: claims burned, escrow released");
  await fetch(`${gw}/cusp/settle`, { method: "POST" });
  const aliceChain = (await reader.getChannel(blocks.atlas, alice.publicKey))!;
  expect("voucher settled on chain", aliceChain.settled === aliceOwed, `${formatTokens(aliceChain.settled)} settled`);
  const atlasMid = (await reader.getBlock(blocks.atlas))!;
  ok(`Atlas block: ${formatTokens(atlasMid.delivered)} delivered, ${formatUsdc(atlasMid.escrowReleased)} of escrow released (delivery beyond the advance)`);
  expect("escrow released past the advance", atlasMid.escrowReleased > 0n, formatUsdc(atlasMid.escrowReleased));

  step("M0: every request is authenticated; a forged buyer header spends nothing");
  type GwStatus = { totals: Record<string, number | string>; alerts: { kind: string; channel?: string; detail: string }[]; channels: { channel: string; owed: string; settledOnChain: string; stranded: unknown }[] };
  const gwStatus = async () => (await (await fetch(`${gw}/cusp/status`)).json()) as GwStatus;
  const owedAt = async (ch: string) => (await gwStatus()).channels.find((c) => c.channel === ch)?.owed;
  const chatBody = (content: string, max = 32) => JSON.stringify({ model: MODEL, messages: [{ role: "user", content }], max_tokens: max });
  const post = (headers: Record<string, string>, body: string) => fetch(`${gw}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
  const signed = (key: ReturnType<typeof newSigningKey>, owner: PublicKey, body: string, channel: string | null = null) => ({
    [HEADERS.buyer]: owner.toBase58(),
    [HEADERS.auth]: signRequest(key, { method: "POST", path: "/v1/chat/completions", owner: owner.toBase58(), channel, body }),
    ...(channel ? { [HEADERS.channel]: channel } : {}),
  });
  const owedBefore = await owedAt(aliceCh.toBase58());
  const forged = await post({ [HEADERS.buyer]: alice.publicKey.toBase58() }, chatBody("stranger, header only"));
  expect("forged buyer header gets 401", forged.status === 401, `HTTP ${forged.status} for a request that names alice and signs nothing`);
  const stranger = newSigningKey();
  const b1 = chatBody("stranger with its own key");
  const strangerRes = await post(signed(stranger, alice.publicKey, b1), b1);
  expect("a key that signs none of alice's channels gets 401", strangerRes.status === 401, `HTTP ${strangerRes.status}`);
  const bearer = await post({ authorization: "Bearer sk-anything", [HEADERS.buyer]: alice.publicKey.toBase58() }, chatBody("bearer"));
  ok(`a bearer key gets HTTP ${bearer.status}: ${((await bearer.json()) as { error: { type: string } }).error.type} (API keys arrive with accounts)`);
  const b2 = chatBody("too long an answer", 5_000);
  const once = signed(ka, alice.publicKey, b2);
  const first = await post(once, b2);
  const replay = await post(once, b2);
  expect("a replayed signed request gets 401", first.status === 400 && replay.status === 401, `first HTTP ${first.status} (invalid, refused before routing), replay HTTP ${replay.status}`);
  expect("alice's channel is untouched", (await owedAt(aliceCh.toBase58())) === owedBefore, `owed ${owedBefore} tokens before and after`);

  step("M0: bad requests and provider 400s record no miss");
  const missesBefore = Number((await gwStatus()).totals.misses);
  try {
    await aliceS.chat({ model: MODEL, messages: [{ role: "user", content: "x" }], max_tokens: 5_000 });
    expect("an invalid request is refused by the gateway", false);
  } catch (e) {
    expect("an invalid request is refused by the gateway", e instanceof GatewayError && e.status === 400, `HTTP ${(e as GatewayError).status}: max_tokens over the manifest's limit, never routed`);
  }
  try {
    await aliceS.chat({ model: MODEL, messages: [{ role: "user", content: "word ".repeat(1_000) }], max_tokens: 64 });
    expect("a provider 400 is passed through", false);
  } catch (e) {
    const body = (e as GatewayError).body as { error?: { type?: string } };
    expect("a provider 400 is passed through, not turned into a 502", e instanceof GatewayError && e.status === 400 && body.error?.type === "cusp_provider_rejected", `HTTP ${(e as GatewayError).status} ${body.error?.type}: Atlas's deployment has a 1,024-token context`);
  }
  const after400 = await gwStatus();
  expect("provider 400 on a bad request records no miss", Number(after400.totals.misses) === missesBefore && Number(after400.totals.heldForReplay) >= 1, `misses ${missesBefore} -> ${after400.totals.misses}; ${after400.totals.heldForReplay} held for verifier replay`);
  expect("nothing missed on alice's channel on chain", (await reader.getChannel(blocks.atlas, alice.publicKey))!.missed === 0n);

  step("M0: a restarted agent resumes from its own latest voucher");
  const aliceS2 = new CuspGatewaySession({ gatewayUrl: gw, owner: alice.publicKey, signer: ka, verifyWith: reader });
  const resumed = await aliceS2.chat({ model: MODEL, messages: [{ role: "user", content: "after a restart" }], max_tokens: 100 });
  expect("restarted session resumes from its own voucher", resumed.verification.ok && resumed.owed > aliceOwed, `new session object, same key: owed ${aliceOwed} -> ${resumed.owed}, voucher signed`);

  step("M0: concurrent requests on one self-custody channel are serialized");
  const openai2 = new OpenAI({ baseURL: `${gw}/v1`, apiKey: "cusp-local", fetch: aliceS2.fetch });
  const burst = await Promise.all(Array.from({ length: 10 }, (_, i) => openai2.chat.completions.create({ model: MODEL, messages: [{ role: "user", content: `Parallel task ${i}` }], max_tokens: 50 })));
  const st1 = await gwStatus();
  expect("10 concurrent requests through one session all served, one at a time", burst.length === 10 && Number(st1.totals.peakChannelConcurrency) === 1, `peak provider calls on one channel: ${st1.totals.peakChannelConcurrency}`);
  // The same burst sent raw, around the session's queue, on Carol's Atlas channel.
  const kca = newSigningKey();
  const { channel: carolAtlas } = await cc.openChannel({ block: blocks.atlas, amount: 3_000n, signer: kca.publicKey });
  const raw = await Promise.all(
    Array.from({ length: 10 }, async (_, i) => {
      const body = chatBody(`raw parallel ${i}`);
      const r = await post(signed(kca, carol.publicKey, body, carolAtlas.toBase58()), body);
      return { status: r.status, owed: r.headers.get(HEADERS.owed) };
    }),
  );
  const servedRaw = raw.filter((r) => r.status === 200);
  expect("the gateway serves one request at a time per channel", servedRaw.length === 1 && raw.every((r) => r.status === 200 || r.status === 429 || r.status === 402), `statuses: ${raw.map((r) => r.status).join(" ")}`);
  expect("no channel ever had two provider calls at once", Number((await gwStatus()).totals.peakChannelConcurrency) === 1);
  // Carol signs for that request but delivers the voucher only after the grace period: see the last step.
  const lateVoucher = signVoucher(kca, carolAtlas, BigInt(servedRaw[0]?.owed ?? "0"));

  step("Resale: Alice sells her unused claims to Bob");
  const resalePrice = pricePerM("0.33");
  const aliceBefore = await reader.usdcBalance(alice.publicKey);
  const devBefore = (await reader.getBlock(blocks.atlas))!.devFeesAccrued;
  const { listing } = await ac.listResale({ block: blocks.atlas, qty: 2_000n, price: resalePrice });
  ok(`listed ${formatTokens(2_000n)} at ${formatPricePerM(resalePrice)} (listing ${short(listing)})`);
  await bc.buyResale({ listing, qty: 2_000n, maxPrice: resalePrice });
  const aliceGot = (await reader.usdcBalance(alice.publicKey)) - aliceBefore;
  ok(`bob bought them; alice received ${formatUsdc(aliceGot)} after the 1% fee, the developer accrued ${formatUsdc((await reader.getBlock(blocks.atlas))!.devFeesAccrued - devBefore)} (held in the block's escrow until a sweep)`);
  expect("bob holds the resold claims", (await claimsOf(bob, blocks.atlas)) === 2_000n);

  step("Emergency pause drill: the guardian pauses, entries stop, exits stay open, block clocks stop");
  await clientOf(guardian).setPaused(true);
  const paused = await reader.getConfig();
  ok(`guardian ${short(guardian.publicKey)} paused the protocol; it lapses on its own at ${new Date(paused.pauseExpiresAt * 1000).toISOString()} (72 h)`);
  const code = async (p: Promise<unknown>) => p.then(() => "ok", (e) => (e as CuspTxError).code ?? (e as Error).message);
  expect("new listings refused while paused", (await code(cc.listResale({ block: blocks.cirrus, qty: 100n, price: pricePerM("0.25") }))) === "Paused");
  await ac.cancelResale(listing);
  ok("alice closed her filled listing while paused (exits are never blocked)");
  expect("the guardian cannot extend its own pause", (await code(clientOf(guardian).setPaused(true))) === "PauseActive");
  expect("the guardian cannot unpause", (await code(clientOf(guardian).setPaused(false))) === "NotAdmin");
  await sleep(2_000);
  const atlasNow = (await reader.getBlock(blocks.atlas))!;
  const lag = (await reader.chainTime()) - (await reader.blockTime(atlasNow));
  expect("block clocks stop while paused", lag > 0, `Atlas's clock is ${lag}s behind the chain`);
  await govC.setPaused(false);
  expect("governance unpaused", !(await reader.getConfig()).paused);

  step("Borealis goes down: misses are recorded, Bob fails over to Atlas");
  const kb = newSigningKey();
  const { channel: bobBorealis } = await bc.openChannel({ block: blocks.borealis, amount: 6_000n, signer: kb.publicKey });
  await bc.openChannel({ block: blocks.atlas, amount: 2_000n, signer: kb.publicKey });
  const bobS = new CuspGatewaySession({ gatewayUrl: gw, owner: bob.publicKey, signer: kb, verifyWith: reader });
  const missesPre = Number((await gwStatus()).totals.misses);
  const longStart = Date.now();
  const long = await bobS.chat({ model: MODEL, messages: [{ role: "user", content: "Write the long report." }], max_tokens: 1_000 }, { channel: bobBorealis.toBase58() });
  const longSecs = (Date.now() - longStart) / 1000;
  expect("a 25 s generation is served and records no miss", long.receipt.receipt.completionTokens === 1_000 && longSecs >= 24 && Number((await gwStatus()).totals.misses) === missesPre, `${long.receipt.receipt.completionTokens} tokens from Borealis in ${longSecs.toFixed(1)}s (the old fixed 15 s limit made this a miss)`);
  await stopService(nodes.borealis);
  ok("Borealis provider node stopped (simulated outage)");
  for (let i = 0; i < 2; i++) {
    try {
      await bobS.chat({ model: MODEL, messages: [{ role: "user", content: `Batch job ${i}` }], max_tokens: 900 }, { channel: bobBorealis.toBase58() });
      expect("request to a down provider fails", false);
    } catch (e) {
      const body = (e as GatewayError).body as { error?: { misses?: { provider: string; tokens: string }[] } };
      const m = body?.error?.misses?.[0];
      ok(`pinned to Borealis: HTTP ${(e as GatewayError).status}, miss of ${m?.tokens} tokens recorded against ${m?.provider}`);
    }
  }
  const failover = await bobS.chat({ model: MODEL, messages: [{ role: "user", content: "Batch job 2" }], max_tokens: 300 });
  const servedBy = (await reader.getProvider(new PublicKey(failover.receipt.receipt.provider)))!;
  expect("unpinned request routed to a healthy provider", servedBy.name === display.atlas, `served by ${servedBy.name}, receipt verified`);
  await fetch(`${gw}/cusp/settle`, { method: "POST" });
  const bobCh = (await reader.getChannel(blocks.borealis, bob.publicKey))!;
  expect("misses reported on chain by the verification service", bobCh.missed > 0n, `${formatTokens(bobCh.missed)} missed on Borealis`);
  // Borealis was down for part of the window: it gets only that share of the escrow for claims nobody used.
  await clientOf(attestor).attestAvailability({ block: blocks.borealis, availabilityBps: 5_000, evidence: "00".repeat(32) });
  ok("attestor recorded Borealis's availability at 50%: half the escrow for its expired claims is held for their holders");

  step("Cirrus serves a cheaper model while claiming the registered weights");
  const kc = newSigningKey();
  await cc.openChannel({ block: blocks.cirrus, amount: 6_000n, signer: kc.publicKey });
  const carolS = new CuspGatewaySession({ gatewayUrl: gw, owner: carol.publicKey, signer: kc, verifyWith: reader });
  const carolRes = [];
  for (let i = 0; i < 3; i++) carolRes.push(await carolS.chat({ model: MODEL, messages: [{ role: "user", content: `Classify ticket ${i}` }], max_tokens: 200 }));
  ok("carol's requests were served and signed; a receipt alone cannot prove the weights");
  const met = carolRes[0].completion.cusp?.metering;
  expect(
    "token inflation above max(1%, 32) is flagged and the lower count billed",
    carolRes.every((r) => r.completion.cusp?.metering?.flagged === true && BigInt(r.completion.cusp.metering.billed) < BigInt(r.receipt.receipt.totalTokens)),
    `Cirrus signed for ${met?.provider} tokens, the gateway counts ${met?.gateway}; carol paid for ${met?.billed}`,
  );
  const flagAlerts = (await gwStatus()).alerts.filter((a) => a.kind === "token_deviation").length;
  ok(`${flagAlerts} token-deviation alerts raised against Cirrus`);
  for (let i = 0; i < 3; i++) await fetch(`${gw}/cusp/attest`, { method: "POST" });
  const cirrusP = (await reader.getProvider(prov.cirrus.authority.publicKey))!;
  const atlasP = (await reader.getProvider(prov.atlas.authority.publicKey))!;
  expect("spot checks catch the substitution", cirrusP.spotChecksFailed > 0 && cirrusP.spotChecksPassed === 0, `Cirrus ${cirrusP.spotChecksFailed} failed, Atlas ${atlasP.spotChecksPassed} passed`);

  step("Final vouchers before the window closes");
  await fetch(`${gw}/cusp/settle`, { method: "POST" });
  const status = (await (await fetch(`${gw}/cusp/status`)).json()) as { totals: Record<string, unknown> };
  ok(`gateway: ${JSON.stringify(status.totals)}`);

  step("Window ends: settlement, slashing, refunds");
  for (const n of names) await waitBlock(blocks[n], sched.windowEnd + GRACE_SECS + 1, "the window and grace period to end");
  // Carol's withheld voucher arrives after the grace period: it can never settle now.
  await fetch(`${gw}/cusp/vouchers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ vouchers: [lateVoucher] }) });
  await fetch(`${gw}/cusp/settle`, { method: "POST" });
  const graceSt = await gwStatus();
  const pastGrace = graceSt.alerts.find((a) => a.kind === "voucher_past_grace" && a.channel === carolAtlas.toBase58());
  const carolRow = graceSt.channels.find((c) => c.channel === carolAtlas.toBase58());
  expect("a past-grace voucher raises an alert and is not marked settled", !!pastGrace && carolRow?.settledOnChain === "0" && !!carolRow?.stranded, pastGrace?.detail ?? "no alert");
  for (const n of names) await adminC.settleBlock(blocks[n]);
  const bobBefore = await reader.usdcBalance(bob.publicKey);
  await bc.claimRefund(blocks.borealis);
  const refund = (await reader.usdcBalance(bob.publicKey)) - bobBefore;
  const bor = (await reader.getBlock(blocks.borealis))!;
  ok(`Borealis: ${formatTokens(bor.missed)} missed -> refund ${formatUsdc(bor.refundPart)} at the clearing price + penalty ${formatUsdc(bor.penaltyPart)} slashed from the bond`);
  expect("bob received refund plus penalty", refund === bor.refundPool && bor.penaltyPart > 0n, formatUsdc(refund));
  for (const [c, blk] of [
    [ac, blocks.atlas],
    [bc, blocks.atlas],
    [bc, blocks.borealis],
    [cc, blocks.atlas],
    [cc, blocks.cirrus],
  ] as [CuspClient, PublicKey][]) await c.closeChannel(blk);
  ok("channels closed; unserved claims were burned as expired, except where escrow is held for them");
  const expiredClaims = await claimsOf(bob, blocks.borealis);
  const bobPre = await reader.usdcBalance(bob.publicKey);
  await bc.redeemExpired(blocks.borealis, expiredClaims);
  const redeemed = (await reader.usdcBalance(bob.publicKey)) - bobPre;
  expect("bob redeemed the escrow held for his expired Borealis claims", redeemed === bor.expiryPool && redeemed > 0n, `${formatTokens(expiredClaims)} -> ${formatUsdc(redeemed)}`);
  for (const n of names) await cc.sweepFees(blocks[n]);
  ok("fees swept from each block's escrow to the treasury (anyone can crank it)");

  step("Pull payments: providers, the developer and the fee recipient withdraw");
  for (const n of names) {
    const p = (await reader.getProvider(prov[n].authority.publicKey))!;
    if (p.bondFree > 0n) await pc[n].withdrawBond(p.bondFree);
    ok(`${display[n].padEnd(14)} earned ${formatUsdc(p.earned)} in total, withdrew ${formatUsdc(p.bondFree)} (bond plus earnings, less any slash)`);
  }
  const owed = (await reader.getModel(model))!.devOwed;
  await clientOf(carol).claimDevFees(model);
  ok(`developer fees of ${formatUsdc(owed)} claimed to the developer (anyone can crank it; it only pays the developer)`);
  const cfgFees = await reader.getConfig();
  const protocolFees = BigInt((await connection.getTokenAccountBalance(cfgFees.treasury)).value.amount) - cfgFees.devOwed;
  await govC.withdrawTreasury(protocolFees);
  expect("treasury paid to the fee recipient only", (await reader.usdcBalance(feeRecipient.publicKey)) === protocolFees, formatUsdc(protocolFees));
  await stopService(gateway);
  for (const n of names) {
    await stopService(nodes[n]);
    await stopService(stubs[n]);
  }

  // ---------------------------------------------------------------- summary
  step("Result");
  const providers = Object.fromEntries(await Promise.all(names.map(async (n) => [n, (await reader.getProvider(prov[n].authority.publicKey))!]))) as Record<string, ProviderView>;
  const finalBlocks = Object.fromEntries(await Promise.all(names.map(async (n) => [n, (await reader.getBlock(blocks[n]))!]))) as Record<string, BlockView>;
  console.log("\n       Providers (CUSP Score inputs are on chain)");
  table(
    names.map((n) => {
      const p = providers[n];
      return {
        provider: display[n],
        earned: formatUsdc(p.earned),
        slashed: formatUsdc(p.bondSlashed),
        delivered: p.tokensDelivered.toString(),
        missed: p.tokensMissed.toString(),
        expired: p.tokensExpired.toString(),
        uptime: `${p.probesOk}/${p.probesTotal}`,
        "spot checks": `${p.spotChecksPassed} ok / ${p.spotChecksFailed} fail`,
        "latency avg": p.latencySamples > 0n ? `${p.latencyMsSum / p.latencySamples}ms` : "-",
        score: (p.scoreBps / 100).toFixed(1),
      };
    }),
  );
  console.log("\n       Blocks");
  table(
    names.map((n) => {
      const b = finalBlocks[n];
      return {
        block: display[n],
        state: b.state,
        clearing: formatPricePerM(b.clearingPrice),
        sold: b.sold.toString(),
        proceeds: formatUsdc(b.proceeds),
        delivered: b.delivered.toString(),
        missed: b.missed.toString(),
        expired: b.expired.toString(),
        released: formatUsdc(b.escrowReleased),
        "refund+penalty": formatUsdc(b.refundPool),
      };
    }),
  );
  console.log("\n       CUSP Curve (prices from real prepaid trades)");
  const curve = await reader.getCurve();
  table(curve.map((r) => ({ model: r.modelId, month: formatDeliveryMonth(r.deliveryMonth), blocks: r.blocks, primary: formatPricePerM(r.primaryPrice), "primary vol": r.primaryVolume.toString(), resale: r.resalePrice ? formatPricePerM(r.resalePrice) : "-", "resale vol": r.resaleVolume.toString() })));
  const cfgEnd = await reader.getConfig();
  const treasury = (await connection.getTokenAccountBalance(cfgEnd.treasury)).value.amount;
  console.log("\n       Money (local test USDC)");
  const money: Record<string, string>[] = [
    { account: "fee recipient (protocol fees)", usdc: formatUsdc(await reader.usdcBalance(feeRecipient.publicKey)) },
    { account: "treasury left", usdc: formatUsdc(BigInt(treasury)) },
    { account: "model developer (fee share)", usdc: formatUsdc(await reader.usdcBalance(developer.publicKey)) },
  ];
  for (const n of names) money.push({ account: `${display[n]} (started 100)`, usdc: formatUsdc(await reader.usdcBalance(prov[n].authority.publicKey)) });
  for (const [n, k] of [["alice", alice], ["bob", bob], ["carol", carol], ["dave", dave]] as [string, Keypair][]) money.push({ account: `${n} (started 50)`, usdc: formatUsdc(await reader.usdcBalance(k.publicKey)) });
  table(money);

  console.log();
  expect("Borealis slashed for its misses", providers.borealis.bondSlashed > 0n && providers.borealis.blocksSlashed === 1, formatUsdc(providers.borealis.bondSlashed));
  expect("Atlas unslashed with full delivery record", providers.atlas.bondSlashed === 0n && providers.atlas.tokensMissed === 0n);
  expect("Score ranks the honest provider first", providers.atlas.scoreBps > providers.cirrus.scoreBps && providers.atlas.scoreBps > providers.borealis.scoreBps, `${providers.atlas.scoreBps} vs ${providers.cirrus.scoreBps} and ${providers.borealis.scoreBps}`);
  expect("developer funded from usage fees", (await reader.usdcBalance(developer.publicKey)) > 0n);
  expect("every escrow emptied", (await Promise.all(names.map((n) => connection.getTokenAccountBalance(finalBlocks[n].escrow)))).every((b) => b.value.amount === "0"));
  expect("all blocks settled", names.every((n) => finalBlocks[n].state === "settled"));
  for (const n of names) await adminC.closeBlock(blocks[n]);
  const gone = await Promise.all(names.map(async (n) => !(await connection.getAccountInfo(blocks[n])) && !(await connection.getAccountInfo(finalBlocks[n].escrow))));
  expect("block accounts closed, rent back to providers", gone.every(Boolean));

  const failed = checks.filter((c) => !c.ok);
  writeFileSync(join(runDir, "e2e-summary.json"), JSON.stringify({ rpc, program: reader.programId, blocks, providers, finalBlocks, curve, checks }, jsonSafe, 2));
  console.log(`\n${failed.length === 0 ? "PASS" : "FAIL"}: ${checks.length - failed.length}/${checks.length} checks in ${((Date.now() - t0) / 1000).toFixed(0)}s. Summary: ${join(runDir, "e2e-summary.json")}`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("\nE2E FAILED:", e instanceof CuspTxError ? `${e.message}\n${e.logs.join("\n")}` : e);
  // API errors from the gateway carry a body (for example the channels it skipped and why): print it whole.
  const body = (e as { error?: unknown }).error;
  if (body && typeof body === "object") console.error("error body:", JSON.stringify(body, null, 2));
  process.exit(1);
});
