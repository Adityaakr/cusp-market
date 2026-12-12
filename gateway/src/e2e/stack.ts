/**
 * A long-running local CUSP market for building apps against: run it with scripts/local-stack.sh, which starts a
 * fresh validator and deploys the program first. It seeds a market at doc scale and keeps every service up:
 *
 *   - two models (labeled stub models) with developer funding routes
 *   - three bonded providers, each with a provider node and a stub model server
 *   - two live blocks (cleared, delivery window open for 30 days), one of them the product doc's worked example
 *   - one open auction in its commit phase, with one sealed bid already in
 *   - a resale listing, and a demo buyer with an open channel and served requests carrying receipts
 *   - the gateway (OpenAI-compatible, with the verification service) and a local test faucet
 *
 * Everything it writes (keys, logs, stack.json) goes in --run-dir. Keys and USDC are local test values.
 */
import { join } from "node:path";
import { writeFileSync } from "node:fs";

import {
  buildManifest,
  Connection,
  createCuspClient,
  CuspGatewaySession,
  defaultConfigParams,
  deliveryMonth,
  formatPricePerM,
  formatTokens,
  formatUsdc,
  Keypair,
  keypairWallet,
  manifestHash,
  millionTokens,
  pricePerM,
  PublicKey,
  usdc,
  type CuspClient,
} from "@cusp/sdk";
import { airdrop, createLocalUsdc, loadOrCreateKeypair, mintLocalUsdc, saveKeypair, signingKeyOf } from "@cusp/sdk/node";

import { flags, jsonSafe, need, serve, sleep } from "../shared/http";
import { spawnService, waitHttp } from "../shared/procs";
import { stubWeightsHash } from "../shared/stub-llm";

const f = flags();
const rpc = f.rpc ?? "http://127.0.0.1:18899";
const runDir = need(f, "run-dir", "CUSP_RUN_DIR");
const adminPath = need(f, "admin", "CUSP_ADMIN_KEY");
const gwPort = Number(f["gateway-port"] ?? 18080);
const faucetPort = Number(f["faucet-port"] ?? 18090);
const stubBase = Number(f["stub-port"] ?? 18101);
const nodeBase = Number(f["node-port"] ?? 18201);
const gw = `http://127.0.0.1:${gwPort}`;

const connection = new Connection(rpc, "confirmed");
const keyDir = join(runDir, "keys");
const logDir = join(runDir, "logs");
const key = (name: string) => loadOrCreateKeypair(join(keyDir, `${name}.json`));
const clientOf = (kp: Keypair): CuspClient => createCuspClient({ connection, wallet: keypairWallet(kp) });
const reader = createCuspClient({ connection });
const log = (s: string) => console.log(`[stack] ${s}`);

const DAY = 86_400;
const MODELS = [
  { id: "cusp-stub/llama-3.1-8b-instruct", weights: "llama-3.1-8b-instruct", devShareBps: 2_000 },
  { id: "cusp-stub/llama-3.3-70b-instruct", weights: "llama-3.3-70b-instruct", devShareBps: 1_000 },
] as const;
const PROVIDERS = [
  { slug: "atlas", name: "Atlas Compute", model: 0, latencyMs: 35 },
  { slug: "borealis", name: "Borealis GPU", model: 0, latencyMs: 60 },
  { slug: "cirrus", name: "Cirrus Cloud", model: 1, latencyMs: 90 },
] as const;

async function waitChain(t: number) {
  while ((await reader.chainTime()) < t) await sleep(500);
}

async function main() {
  const admin = loadOrCreateKeypair(adminPath);
  const guardian = key("guardian");
  const emergency = key("emergency");
  const feeRecipient = key("fee-recipient");
  const attestor = key("attestor");
  const relayer = key("relayer");
  const developers = MODELS.map((_, i) => key(`model-developer-${i}`));
  const buyers = { demo: key("demo-buyer"), b: key("buyer-b"), c: key("buyer-c") };
  const provKeys = PROVIDERS.map((p) => ({ authority: key(`${p.slug}-authority`), receipt: key(`${p.slug}-receipt`) }));

  log("funding local wallets");
  for (const k of [attestor, relayer, ...developers, ...Object.values(buyers), ...provKeys.map((p) => p.authority)]) await airdrop(connection, k.publicKey, 20);
  const usdcMint = await createLocalUsdc(connection, admin);
  for (const p of provKeys) await mintLocalUsdc(connection, admin, usdcMint, p.authority.publicKey, usdc(10_000));
  for (const b of Object.values(buyers)) await mintLocalUsdc(connection, admin, usdcMint, b.publicKey, usdc(5_000));
  for (const k of [relayer, feeRecipient, ...developers]) await mintLocalUsdc(connection, admin, usdcMint, k.publicKey, 0n);

  // The deployer is the program's upgrade authority, so it initializes the config. On this local stack it also stays
  // the admin, so you can try governance calls (pause, verify a model) with its key; on mainnet the admin is a Squads
  // vault and the upgrade authority moves there too (docs/mainnet-readiness.md).
  log("protocol config");
  const adminC = clientOf(admin);
  const roles = { guardian: guardian.publicKey, attestor: attestor.publicKey, feeRecipient: feeRecipient.publicKey, emergency: emergency.publicKey };
  await adminC.initConfig({ usdcMint, admin: admin.publicKey, roles, params: defaultConfigParams({ minProviderBond: usdc(100), minBidDeposit: usdc(1), channelDisputeSecs: 600, settleGraceSecs: DAY, clearGraceSecs: DAY }) });

  log("models");
  const modelAddrs: PublicKey[] = [];
  for (const [i, m] of MODELS.entries()) {
    const { model } = await clientOf(developers[i]).registerModel({ modelId: m.id, weightsHash: stubWeightsHash(m.weights), developer: developers[i].publicKey, devShareBps: m.devShareBps });
    await adminC.verifyModel(model, true);
    modelAddrs.push(model);
  }

  log("stub models, provider nodes, gateway");
  for (const [i, p] of PROVIDERS.entries()) {
    const m = MODELS[p.model];
    spawnService(`stub-${p.slug}`, "src/stub-model.ts", ["--port", `${stubBase + i}`, "--model", m.id, "--weights", m.weights, "--latency-ms", `${p.latencyMs}`], logDir);
    spawnService(
      `node-${p.slug}`,
      "src/provider-node.ts",
      ["--port", `${nodeBase + i}`, "--backend", `http://127.0.0.1:${stubBase + i}`, "--provider", reader.pdas.provider(provKeys[i].authority.publicKey).toBase58(), "--receipt-key", join(keyDir, `${p.slug}-receipt.json`), "--model", m.id, "--weights-hash", stubWeightsHash(m.weights)],
      logDir,
    );
  }
  spawnService("gateway", "src/gateway.ts", ["--port", `${gwPort}`, "--cluster", "localnet", "--rpc", rpc, "--relayer", join(keyDir, "relayer.json"), "--attestor", join(keyDir, "attestor.json"), "--data", join(runDir, "gateway"), "--settle-ms", "5000", "--attest-ms", "15000"], logDir);
  for (let i = 0; i < PROVIDERS.length; i++) await waitHttp(`http://127.0.0.1:${nodeBase + i}/health`);
  await waitHttp(`${gw}/health`);

  log("providers bond and join");
  const pc = provKeys.map((p) => clientOf(p.authority));
  const providers: PublicKey[] = [];
  for (const [i, p] of PROVIDERS.entries()) {
    // Endpoints live in the provider's off-chain manifest; the chain holds its hash, and the gateway routes by it.
    const manifest = buildManifest({ provider: provKeys[i].authority.publicKey, name: p.name, endpoints: [`http://127.0.0.1:${nodeBase + i}`], receiptSigners: [provKeys[i].receipt.publicKey], statementSigner: provKeys[i].authority.publicKey });
    const r = await pc[i].registerProvider({ name: p.name, manifestHash: manifestHash(manifest), receiptSigners: [provKeys[i].receipt.publicKey], bond: usdc(2_000) });
    const posted = await fetch(`${gw}/cusp/manifests`, { method: "POST", body: JSON.stringify(manifest) });
    if (!posted.ok) throw new Error(`gateway refused ${p.slug}'s manifest: ${await posted.text()}`);
    providers.push(r.provider);
  }

  // Two blocks that go live now (short auction, 30-day window) and one open auction for next month.
  const now = await reader.chainTime();
  const thisMonth = deliveryMonth(new Date(now * 1000));
  const nextMonth = deliveryMonth(new Date((now + 32 * DAY) * 1000));
  const live = { commitEnd: now + 10, revealEnd: now + 18, windowStart: now + 18, windowEnd: now + 18 + 30 * DAY };
  log("live auctions (10s commit, 8s reveal)");
  const atlasBlock = (await pc[0].listBlock({ model: modelAddrs[0], quantity: millionTokens(1_000), reservePrice: pricePerM("0.25"), minTpm: 40_000n, deliveryMonth: thisMonth, ...live })).block;
  const cirrusBlock = (await pc[2].listBlock({ model: modelAddrs[1], quantity: millionTokens(500), reservePrice: pricePerM("0.80"), minTpm: 20_000n, deliveryMonth: thisMonth, ...live })).block;
  const bc = { demo: clientOf(buyers.demo), b: clientOf(buyers.b), c: clientOf(buyers.c) };
  // The product doc's worked example: A bids for 600M, B sets the price at $0.30 and takes the remaining 400M.
  const sealed = [
    { c: bc.demo, s: (await bc.demo.commitBid({ block: atlasBlock, price: pricePerM("0.32"), qty: millionTokens(600) })).sealed },
    { c: bc.b, s: (await bc.b.commitBid({ block: atlasBlock, price: pricePerM("0.30"), qty: millionTokens(500) })).sealed },
    { c: bc.c, s: (await bc.c.commitBid({ block: atlasBlock, price: pricePerM("0.27"), qty: millionTokens(300) })).sealed },
    { c: bc.b, s: (await bc.b.commitBid({ block: cirrusBlock, price: pricePerM("0.95"), qty: millionTokens(300) })).sealed },
    { c: bc.c, s: (await bc.c.commitBid({ block: cirrusBlock, price: pricePerM("0.88"), qty: millionTokens(250) })).sealed },
  ];
  await waitChain(live.commitEnd);
  for (const x of sealed) await x.c.revealBid(x.s);
  await waitChain(live.revealEnd);
  for (const b of [atlasBlock, cirrusBlock]) await adminC.clearAuction(b);
  for (const [b, who] of [
    [atlasBlock, buyers.demo],
    [atlasBlock, buyers.b],
    [atlasBlock, buyers.c],
    [cirrusBlock, buyers.b],
    [cirrusBlock, buyers.c],
  ] as [PublicKey, Keypair][])
    await adminC.settleBid(b, who.publicKey);
  for (const b of [atlasBlock, cirrusBlock]) {
    const v = (await reader.getBlock(b))!;
    log(`block ${b.toBase58().slice(0, 8)}… cleared at ${formatPricePerM(v.clearingPrice)}, sold ${formatTokens(v.sold)}, proceeds ${formatUsdc(v.proceeds)}`);
  }

  log("open auction for next month");
  const open = { commitEnd: now + 2 * 3_600, revealEnd: now + 3 * 3_600, windowStart: now + 3 * 3_600, windowEnd: now + 3 * 3_600 + 30 * DAY };
  const borealisBlock = (await pc[1].listBlock({ model: modelAddrs[0], quantity: millionTokens(2_000), reservePrice: pricePerM("0.24"), minTpm: 75_000n, deliveryMonth: nextMonth, ...open })).block;
  const openBid = (await bc.c.commitBid({ block: borealisBlock, price: pricePerM("0.27"), qty: millionTokens(800) })).sealed;
  writeFileSync(join(runDir, "buyer-c-sealed-bid.json"), JSON.stringify(openBid, jsonSafe, 2));

  log("demo buyer redeems through the gateway");
  // The agent's session key signs vouchers; the owner's wallet only opens and closes the channel.
  const sessionKp = Keypair.generate();
  saveKeypair(join(keyDir, "demo-buyer-session.json"), sessionKp);
  const session = signingKeyOf(sessionKp);
  const { channel } = await bc.demo.openChannel({ block: atlasBlock, amount: millionTokens(300), signer: session.publicKey });
  const demo = new CuspGatewaySession({ gatewayUrl: gw, owner: buyers.demo.publicKey, signer: session, verifyWith: reader });
  for (let i = 0; i < 5; i++) await demo.chat({ model: MODELS[0].id, messages: [{ role: "user", content: `Seed request ${i}: summarize the CUSP market.` }], max_tokens: 256 });
  await demo.deliver();
  await fetch(`${gw}/cusp/settle`, { method: "POST" });

  log("resale listings");
  const listing = (await bc.demo.listResale({ block: atlasBlock, qty: millionTokens(150), price: pricePerM("0.33") })).listing;
  const listingB = (await bc.b.listResale({ block: cirrusBlock, qty: millionTokens(50), price: pricePerM("0.99") })).listing;
  await fetch(`${gw}/cusp/attest`, { method: "POST" });

  const stack = {
    note: "Local CUSP stack: local validator, local test USDC, local test keys. Models are LABELED STUB servers, not LLMs.",
    rpc,
    rpcWs: rpc.replace(/^http/, "ws").replace(/:(\d+)$/, (_m, p) => `:${Number(p) + 1}`),
    gateway: `${gw}/v1`,
    gatewayApi: { market: `${gw}/cusp/market`, status: `${gw}/cusp/status`, receipts: `${gw}/cusp/receipts`, vouchers: `${gw}/cusp/vouchers` },
    faucet: `http://127.0.0.1:${faucetPort}/faucet`,
    programId: reader.programId,
    usdcMint,
    config: reader.pdas.config(),
    models: MODELS.map((m, i) => ({ modelId: m.id, address: modelAddrs[i], weightsHash: stubWeightsHash(m.weights), developer: developers[i].publicKey, devShareBps: m.devShareBps, stub: true })),
    providers: PROVIDERS.map((p, i) => ({ name: p.name, provider: providers[i], authority: provKeys[i].authority.publicKey, endpoint: `http://127.0.0.1:${nodeBase + i}`, model: MODELS[p.model].id })),
    blocks: {
      liveWorkedExample: atlasBlock,
      live70b: cirrusBlock,
      openAuction: borealisBlock,
    },
    listings: [listing, listingB],
    demoBuyer: {
      publicKey: buyers.demo.publicKey,
      keypairFile: join(keyDir, "demo-buyer.json"),
      sessionKeyFile: join(keyDir, "demo-buyer-session.json"),
      channel,
    },
    keysDir: keyDir,
    logsDir: logDir,
  };
  const stackFile = join(runDir, "stack.json");
  writeFileSync(stackFile, JSON.stringify(stack, jsonSafe, 2));

  await serve(
    faucetPort,
    "127.0.0.1",
    {
      "GET /stack": () => ({ json: stack }),
      // Local test faucet: SOL from the validator's faucet and freshly minted local test USDC.
      "POST /faucet": async (_req, body) => {
        const r = JSON.parse(body || "{}") as { owner?: string; usdc?: number; sol?: number };
        let owner: PublicKey;
        try {
          owner = new PublicKey(r.owner ?? "");
        } catch {
          return { status: 400, json: { error: { message: "owner must be a base58 public key" } } };
        }
        const sol = Math.min(r.sol ?? 2, 10);
        const amount = usdc(Math.min(r.usdc ?? 1_000, 100_000));
        await airdrop(connection, owner, sol);
        const account = await mintLocalUsdc(connection, admin, usdcMint, owner, amount);
        return { json: { owner, sol, usdc: formatUsdc(amount), account, note: "local test SOL and USDC" } };
      },
    },
    "faucet",
  );

  console.log(`
CUSP local stack is up (Ctrl-C stops everything)

  RPC          ${rpc}
  Gateway      ${gw}/v1   (OpenAI-compatible; send x-cusp-buyer and vouchers, see sdk/README.md)
  Market API   ${gw}/cusp/market
  Faucet       POST http://127.0.0.1:${faucetPort}/faucet {"owner":"<pubkey>","usdc":1000}
  Program      ${reader.programId.toBase58()}
  Test USDC    ${usdcMint.toBase58()}
  Stack file   ${stackFile}

  Live blocks: ${atlasBlock.toBase58()} (the doc's worked example) and ${cirrusBlock.toBase58()}
  Open auction (commit phase for 2h): ${borealisBlock.toBase58()}
  Models are served by LABELED STUB model servers (deterministic text, not LLMs).
`);
}

main().catch((e) => {
  console.error("local stack failed:", e);
  process.exit(1);
});
