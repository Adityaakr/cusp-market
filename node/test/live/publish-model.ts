/**
 * Publishing a model of one's own, end to end: a GGUF file the catalogue has never seen becomes a model buyers can ask
 * for by name.
 *
 *   quickstart --model-path (hash, load, time a real answer, connect) → login --pubkey → register, signed by the wallet
 *   (stake, receipt key, the model's entry and its price in one go) → listed in /v1/models and in the app → paid by
 *   name, the receipt carrying the file's sha256 → never picked by cusp/auto or as a stand-in → a second model added to
 *   the running node → one that cannot load refused → unpublish.
 *
 * The files are a few hundred bytes of GGUF header and the engine is a stub (node/install/test): no model runs. Two
 * worlds: a local validator with the devnet program and `wrangler dev` (default), or devnet with the live gateway:
 *
 *   npx tsx test/live/publish-model.ts [result.json]
 *   CUSP_LIVE=devnet npx tsx test/live/publish-model.ts [result.json]
 *   CUSP_NODE_BINARY=/path/cusp-node ...   # a release binary instead of this checkout
 *
 * Local: CUSP_V2_SO and CUSP_SF_SO as in journey-localnet.ts. Devnet: the wallet is funded by the provider faucet and
 * the buyer by the credit faucet (one claim a day per network), its offers are closed at the end, any other cluster is
 * refused. CUSP_LIVE_KEYS=<folder> keeps the throwaway wallets there. CUSP_LIVE_WALLET=<keypair file> uses a wallet that
 * already holds 10 CUSP USDC and some SOL, instead of the faucet.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ed25519 } from "@noble/curves/ed25519";
import { createAssociatedTokenAccountIdempotent, createMint, createTransferInstruction, getAssociatedTokenAddressSync, mintTo } from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, sendAndConfirmTransaction, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";

import { encodeBase58 } from "@cusp/sdk/base58";
import { PAYMENT_CHANNELS_MAINNET_SO_SHA256, PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER } from "@cusp/sdk/payment-channels";
import { CUSP_V2_PROGRAM_ID, CuspProgramClient, DEVNET_PARAMS } from "@cusp/sdk/program";
import { modelEntry, ProviderTxBuilder } from "@cusp/sdk/provider-tx";
import { verifyReceiptV1, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

import { CuspApi } from "../../../lib/cusp/api";
import { pickLiveModel } from "../../../lib/cusp/live-model";
import { gguf } from "../../install/test/gguf-fixture";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const API_DIR = join(ROOT, "api");
const WRANGLER = join(API_DIR, "node_modules/.bin/wrangler");
const DEVNET = process.env.CUSP_LIVE === "devnet";
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const PORT = Number(process.env.CUSP_LIVE_PORT ?? 29800);
const RPC = DEVNET ? (process.env.CUSP_IT_RPC ?? "https://api.devnet.solana.com") : `http://127.0.0.1:${PORT}`;
const GW = DEVNET ? (process.env.CUSP_API_URL ?? "https://api.cusp.fi") : `http://127.0.0.1:${PORT + 300}`;
const ENGINE = `http://127.0.0.1:${PORT + 301}`;
const CHANNELS = "CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX";
const SF_SO = process.env.CUSP_SF_SO ?? join(homedir(), ".cache/cusp", `payment_channels-${PAYMENT_CHANNELS_MAINNET_SO_SHA256}.so`);
const V2_SO = process.env.CUSP_V2_SO ?? join(homedir(), ".cache/cusp", "cusp-v2-devnet.so");
const OUT = process.argv[2];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const children: ChildProcess[] = [];
const result: Record<string, unknown> = { at: new Date().toISOString(), world: DEVNET ? `devnet, ${GW}` : "local validator, wrangler dev" };
const t0 = Date.now();
const step = (name: string, facts: unknown = true) => {
  result[name] = facts;
  console.log(`✓ ${name}  (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
};

async function until<T>(what: string, secs: number, read: () => Promise<T | null | undefined | false>): Promise<T> {
  const end = Date.now() + secs * 1000;
  let last: unknown;
  do {
    try {
      const v = await read();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(DEVNET ? 1000 : 300);
  } while (Date.now() < end);
  throw new Error(`not within ${secs} s: ${what}${last ? ` (${String(last)})` : ""}`);
}

let log = "";
function child(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): ChildProcess {
  const c = spawn(cmd, args, { ...opts, env: opts.env ?? process.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  for (const s of [c.stdout!, c.stderr!]) s.on("data", (d) => (log += d));
  children.push(c);
  return c;
}
const kill = (c: ChildProcess, sig: NodeJS.Signals) => {
  try {
    if (c.exitCode === null && c.pid) process.kill(-c.pid, sig);
  } catch {
    /* gone */
  }
};

async function main(): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), "cusp-publish-"));
  const HOME = join(tmp, "home");
  const bin = join(HOME, ".cusp", "bin", "cusp-node");
  mkdirSync(dirname(bin), { recursive: true });
  const conn = new Connection(RPC, "confirmed");
  const funded = DEVNET ? process.env.CUSP_LIVE_WALLET : undefined;
  const wallet = funded ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(funded, "utf8")) as number[])) : Keypair.generate();
  const buyer = Keypair.generate();
  const me = wallet.publicKey.toBase58();
  if (DEVNET) {
    assert.equal(await conn.getGenesisHash(), DEVNET_GENESIS, "devnet only");
    if (process.env.CUSP_LIVE_KEYS) {
      mkdirSync(process.env.CUSP_LIVE_KEYS, { recursive: true, mode: 0o700 });
      for (const [n, k] of [["provider", wallet], ["buyer", buyer]] as const) writeFileSync(join(process.env.CUSP_LIVE_KEYS, `publish-${n}-${k.publicKey.toBase58().slice(0, 6)}.json`), JSON.stringify([...k.secretKey]), { mode: 0o600 });
    }
  }

  // Both are new each run: a handle stays with the wallet that took it, and a fresh node has not linked that wallet yet.
  const run = Date.now();
  const handle = `e2e-${me.slice(0, 6).toLowerCase()}-${run.toString(36).slice(-5)}`;
  const model = (file: string, name: string) => {
    const path = join(HOME, file);
    writeFileSync(path, Buffer.concat([gguf({ "general.architecture": "llama", "general.name": name, "llama.context_length": 8192, "general.file_type": 15 }), Buffer.from(`${me} ${name} ${run}`)]));
    return { path, sha: createHash("sha256").update(Buffer.concat([gguf({ "general.architecture": "llama", "general.name": name, "llama.context_length": 8192, "general.file_type": 15 }), Buffer.from(`${me} ${name} ${run}`)])).digest("hex") };
  };
  const tale = model("tiny-tale-1b.Q4_K_M.gguf", "Tiny Tale 1B");
  const verse = model("tiny-verse-1b.Q4_K_M.gguf", "Tiny Verse 1B");
  const heavy = model("cannot-load-70b.Q4_K_M.gguf", "Heavy 70B");
  const ID = `${handle}/tiny-tale`;
  const ID2 = `${handle}/tiny-verse`;

  const env: NodeJS.ProcessEnv = { HOME, PATH: `${join(ROOT, "node/install/test/bin")}${delimiter}${process.env.PATH}`, TMPDIR: process.env.TMPDIR, CUSP_API: GW, CUSP_RPC: RPC, OLLAMA_HOST: ENGINE };
  const cli = (...args: string[]) =>
    new Promise<{ code: number | null; out: string; err: string }>((done) => {
      const c = spawn(bin, args, { env, stdio: ["ignore", "pipe", "pipe"] });
      let [out, err] = ["", ""];
      c.stdout.on("data", (d) => (out += d));
      c.stderr.on("data", (d) => (err += d));
      c.on("exit", (code) => done({ code, out, err }));
    });
  const ok = async (...args: string[]) => {
    const r = await cli(...args);
    assert.equal(r.code, 0, `cusp-node ${args.join(" ")}\n${r.out}${r.err}`);
    return r;
  };
  const get = async <T>(path: string) => (await (await fetch(`${GW}${path}`)).json()) as T;
  const call = (path: string, body: unknown, token?: string) => fetch(`${GW}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-cusp-traffic": "internal", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const post = async <T>(path: string, body: unknown, token?: string) => {
    const r = await call(path, body, token);
    const t = await r.text();
    assert.ok(r.ok, `${path}: ${r.status} ${t}`);
    return JSON.parse(t) as T;
  };
  const signIn = async (k: Keypair) => {
    const ch = await post<{ message: string; token: string }>("/v1/auth/challenge", { wallet: k.publicKey.toBase58() });
    return (await post<{ session: string }>("/v1/auth/verify", { ...ch, signature: encodeBase58(ed25519.sign(new TextEncoder().encode(ch.message), k.secretKey.slice(0, 32))) })).session;
  };
  const sign = async (out: string) => {
    const steps = (JSON.parse(out) as { steps: { what: string; unsigned: string }[] }).steps;
    assert.ok(steps.length && steps.every((s) => s.unsigned), out);
    const sent: { what: string; signature: string }[] = [];
    for (const s of steps) {
      const tx = Transaction.from(Buffer.from(s.unsigned, "base64"));
      tx.partialSign(wallet);
      const signature = await conn.sendRawTransaction(tx.serialize());
      const done = await conn.confirmTransaction(signature, "confirmed");
      assert.equal(done.value.err, null, `${s.what}: ${JSON.stringify(done.value.err)}`);
      sent.push({ what: s.what, signature });
    }
    return sent;
  };
  type Listed = { id: string; name: string; cusp: { community?: boolean; endpoints: number; fingerprint?: string; pricing: { prompt: string | null }; speed?: { tps_p50: number; label?: string; source?: string } | null; creator?: { handle: string; provider: string }; file?: string | null } };
  const listed = async (id: string) => (await get<{ data: Listed[] }>("/v1/models")).data.find((m) => m.id === id);
  const sync = () => call(`/v1/providers/${me}/sync`, {}).catch(() => null);
  let registered = false;

  try {
    /* ---------- the world ---------- */
    child(process.execPath, [join(ROOT, "node/install/test/stub-engine.mjs"), "--port", String(PORT + 301)]);
    if (!DEVNET) {
      for (const f of [SF_SO, V2_SO]) assert.ok(existsSync(f), `missing program binary ${f}; see journey-localnet.ts`);
      const [admin, treasury, router, gateway] = [Keypair.generate(), Keypair.generate(), Keypair.generate(), Keypair.generate()];
      child("solana-test-validator", ["--reset", "--quiet", "--ledger", join(tmp, "ledger"), "--rpc-port", String(PORT), "--faucet-port", String(PORT + 2), "--gossip-port", String(PORT + 3), "--dynamic-port-range", `${PORT + 4}-${PORT + 200}`, "--bpf-program", CHANNELS, SF_SO, "--upgradeable-program", CUSP_V2_PROGRAM_ID.toBase58(), V2_SO, admin.publicKey.toBase58()]);
      const persist = join(tmp, "gateway");
      const migrated = new Promise<void>((done, fail) => {
        child(WRANGLER, ["d1", "migrations", "apply", "cusp-api", "--local", "--persist-to", persist], { cwd: API_DIR, env: { ...process.env, CI: "1" } }).on("exit", (c) => (c === 0 ? done() : fail(new Error("migrations failed"))));
      });
      await until("validator", 60, async () => !!(await conn.getLatestBlockhash()));
      await Promise.all([admin, treasury, wallet].map(async (k) => conn.confirmTransaction(await conn.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL), "confirmed")));
      const mint = await createMint(conn, admin, admin.publicKey, null, 6, undefined, { commitment: "confirmed" });
      const program = new CuspProgramClient(conn);
      // Only the config: no catalogue model is on chain, so the entry of this one is the provider's own doing.
      await sendAndConfirmTransaction(conn, new Transaction().add(await program.initConfig(admin.publicKey, mint, admin.publicKey, { operator: admin.publicKey, attestors: [admin.publicKey], claimVerifier: admin.publicKey, pauser: admin.publicKey }, DEVNET_PARAMS)), [admin], { commitment: "confirmed" });
      for (const [k, micro] of [[treasury, 100_000_000n], [wallet, 11_000_000n]] as const) await mintTo(conn, admin, mint, await createAssociatedTokenAccountIdempotent(conn, admin, mint, k.publicKey, { commitment: "confirmed" }), admin, micro, [], { commitment: "confirmed" });
      await migrated;
      const seed = (k: Keypair) => hex(k.secretKey.slice(0, 32));
      const vars = { GATEWAY_KEY: seed(gateway), ROUTER_KEY: seed(router), TREASURY_KEY: seed(treasury), SESSION_SECRET: seed(Keypair.generate()), ADMIN_TOKEN: "local", HOUSE_PROVIDERS: "[]", SOLANA_RPC_URL: RPC, LEG2_MINT: mint.toBase58(), PAYMENT_MINTS: mint.toBase58(), PC_TREASURY_OWNER: PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER.toBase58(), PAYMENTS_OPS_INTERVAL_SECS: "60" };
      child(WRANGLER, ["dev", "--local", "--port", String(PORT + 300), "--ip", "127.0.0.1", "--persist-to", persist, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd: API_DIR, env: { ...process.env, CI: "1" } });
      await until("gateway", 60, async () => (await fetch(`${GW}/`)).ok);
    }
    await until("engine", 10, async () => (await fetch(`${ENGINE}/api/version`)).ok);
    if (process.env.CUSP_NODE_BINARY) copyFileSync(resolve(process.env.CUSP_NODE_BINARY), bin);
    else writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${join(ROOT, "node/install/bin/run.mjs")}" "$@"\n`);
    chmodSync(bin, 0o755);
    step("version", (await ok("version")).out.trim());

    /* ---------- the file is seen, though no catalogue lists it ---------- */
    const seen = JSON.parse((await ok("models", "inspect", tale.path, "--json")).out) as { servable: boolean; publishable: boolean; note: string };
    assert.deepEqual([seen.servable, seen.publishable], [false, true], seen.note);
    step("models inspect: publishable", seen.note.replaceAll(HOME, "~"));

    /* ---------- a new node publishes it ---------- */
    child(bin, ["quickstart", "--yes", "--model-path", tale.path, "--as", ID, "--no-service", "--no-register"], { env });
    type St = { state?: { pid: number; signer: string; link: { phase: string; status: string | null }; models?: unknown }; config: { provider: string } };
    const status = async () => JSON.parse((await ok("status", "--json")).out) as St;
    const up = await until("quickstart connects", 90, async () => existsSync(join(HOME, ".cusp/node/state.json")) && (await status()).state?.link.phase === "connected" && status());
    const pid = up.state!.pid;
    assert.match((await ok("login", "--pubkey", me)).out, new RegExp(`connected as provider ${me}`));
    step("quickstart --model-path: hashed, loaded, timed, connected", { id: ID, sha256: tale.sha, node: up.state!.signer });

    /* ---------- the wallet registers: stake, receipt key, the model's entry, its price ---------- */
    if (DEVNET) {
      const session = await signIn(wallet);
      await until("the gateway sees the node", 30, async () => (await get<{ nodes: unknown[] }>(`/v1/providers/${me}/onboarding`)).nodes.length > 0);
      if (!funded) await post(`/v1/providers/${me}/fund`, {}, session);
      await until("funds arrive", 60, async () => (await conn.getBalance(wallet.publicKey)) > 0);
      await sleep(3000);
    }
    assert.equal(await conn.getAccountInfo(new PublicKey(modelEntry(tale.sha))), null, "no entry before");
    const prices = ["--price-in", "0.4", "--price-out", "1.2"];
    const before = await conn.getBalance(wallet.publicKey);
    const txs = await sign((await ok("register", "--name", handle, "--stake", "10", ...prices, "--json")).out);
    registered = true;
    await sync();
    assert.ok(await conn.getAccountInfo(new PublicKey(modelEntry(tale.sha))), "the entry is on chain");
    step("register, signed in the wallet: the model's entry is on chain", { transactions: txs, solSpent: (before - (await conn.getBalance(wallet.publicKey))) / LAMPORTS_PER_SOL });

    /* ---------- listed ---------- */
    const row = await until("listed with a price and an endpoint", 120, async () => {
      const m = await listed(ID);
      return m?.cusp.endpoints === 1 && m.cusp.pricing.prompt ? m : null;
    });
    assert.deepEqual([row.cusp.community, row.cusp.fingerprint, row.cusp.creator?.handle, row.cusp.creator?.provider, row.cusp.file], [true, tale.sha, handle, me, "tiny-tale-1b.Q4_K_M.gguf"]);
    assert.ok(row.cusp.speed && row.cusp.speed.tps_p50 > 0 && row.cusp.speed.label);
    const app = (await new CuspApi(GW).models()).data;
    assert.ok(app.some((m) => m.id === ID && m.cusp.community), "the app's client reads it");
    assert.notEqual(pickLiveModel(app), ID, "never an example");
    step("listed in /v1/models as a community model", { ...row, cusp: { ...row.cusp, creator: row.cusp.creator } });

    /* ---------- bought by name, and only by name ---------- */
    const bs = await signIn(buyer);
    const claim = await call("/v1/credits/faucet", {}, bs);
    const { key } = await post<{ key: string }>("/v1/keys", { name: "publish-e2e" }, bs);
    if (funded && !claim.ok) {
      // The faucet is used up for this network: the wallet hands the buyer 0.2 CUSP USDC, and the buyer deposits it.
      const to = (await get<{ mints: { mint: string; name: string; tokenAccount: string }[] }>("/v1/credits/deposit")).mints[0]!;
      const mint = new PublicKey(to.mint);
      const ata = await createAssociatedTokenAccountIdempotent(conn, wallet, mint, buyer.publicKey, { commitment: "confirmed" });
      const send = (payer: Keypair, ...ixs: TransactionInstruction[]) => sendAndConfirmTransaction(conn, new Transaction({ feePayer: payer.publicKey }).add(...ixs), [payer], { commitment: "confirmed" });
      await send(wallet, SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: buyer.publicKey, lamports: 2_000_000 }), createTransferInstruction(getAssociatedTokenAddressSync(mint, wallet.publicKey), ata, wallet.publicKey, 200_000n));
      const signature = await send(buyer, createTransferInstruction(ata, new PublicKey(to.tokenAccount), buyer.publicKey, 200_000n));
      await until("the deposit is credited", 45, async () => (await call("/v1/credits/deposit", { signature }, key)).ok);
      step("the buyer deposits 0.2 CUSP USDC", { signature });
    }
    type Answer = { model: string; choices: { message: { content: string } }[]; cusp: { receipt: SignedReceiptV1; costMicro: string; provider: string; tier: string } };
    const chat = (m: string) => call("/v1/chat/completions", { model: m, max_tokens: 32, messages: [{ role: "user", content: "tell me a tiny tale" }] }, key);
    const r = await chat(ID);
    assert.equal(r.status, 200, `${await r.clone().text()} (credits: ${claim.status})`);
    const a = (await r.json()) as Answer;
    assert.deepEqual([a.model, a.cusp.provider], [ID, me]);
    assert.ok(BigInt(a.cusp.costMicro) > 0n);
    const v = verifyReceiptV1(a.cusp.receipt, { registeredSigners: [up.state!.signer], provider: me, model: ID, manifestRoot: tale.sha });
    assert.ok(v.ok, JSON.stringify(v.checks));
    step("paid by name: the receipt carries the file's sha256", { requestId: r.headers.get("x-request-id") ?? undefined, costMicro: a.cusp.costMicro, tier: a.cusp.tier, manifestRoot: a.cusp.receipt.receipt.manifestRoot });
    const auto = await chat("cusp/auto");
    const picked = auto.ok ? ((await auto.json()) as Answer).model : (((await auto.json()) as { error: { code: string } }).error.code);
    assert.notEqual(picked, ID);
    if (!DEVNET) assert.equal(picked, "no_provider_available", "nothing but a community model is live here");
    step("cusp/auto does not pick it", picked);

    /* ---------- a second model on the running node; one that cannot load ---------- */
    const more = JSON.parse((await ok("models", "publish", verse.path, "--as", ID2, "--yes", "--json")).out) as { fingerprint: string };
    assert.equal(more.fingerprint, verse.sha);
    assert.equal((await status()).state!.pid, pid, "the same process");
    const priced = await sign((await ok("offer", "--model", ID2, ...prices, "--json")).out);
    await sync();
    await until("both are listed", 60, async () => (await listed(ID)) && (await listed(ID2))?.cusp.fingerprint === verse.sha);
    const no = await cli("models", "publish", heavy.path, "--as", `${handle}/heavy`, "--yes");
    assert.equal(no.code, 1);
    assert.match(no.out + no.err, /does not run on this machine: .*more system memory/);
    assert.equal(await listed(`${handle}/heavy`), undefined);
    step("a second model joins the running node, priced in the wallet", priced);
    step("one that cannot load is refused", (no.out + no.err).split("\n").find((l) => /does not run/.test(l))!.trim());

    /* ---------- off the market ---------- */
    await ok("models", "unpublish", ID2);
    await until("the unpublished model is offline", 30, async () => !(await listed(ID2))?.cusp.endpoints);
    const offer = await sign((await ok("offer", "--model", ID, "--close", "--json")).out);
    // The other offer closes by its fingerprint: the node no longer serves that model.
    const b = new ProviderTxBuilder(me).closeOfferTx(ID2, verse.sha);
    const close = new Transaction({ feePayer: wallet.publicKey, ...(await conn.getLatestBlockhash()) });
    for (const i of b.instructions) close.add(new TransactionInstruction({ programId: new PublicKey(i.programId), data: Buffer.from(i.data), keys: i.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })) }));
    await sendAndConfirmTransaction(conn, close, [wallet], { commitment: "confirmed" });
    registered = false;
    await sync();
    await until("no price, no traffic", 90, async () => (await chat(ID)).status === 503);
    step("unpublish, and the offer closed", offer);
    result.ok = true;
  } catch (e) {
    result.ok = false;
    result.error = String(e);
    console.error(log.slice(-4000));
    throw e;
  } finally {
    if (DEVNET && registered) {
      const c = await cli("offer", "--close", "--json").catch(() => null);
      if (c?.code === 0) await sign(c.out).then(sync).then(() => console.log("offers closed"), (e) => console.error(`closing the offers: ${String(e)}`));
    }
    if (OUT) writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
    for (const c of children.reverse()) kill(c, "SIGTERM");
    await sleep(1500);
    for (const c of children) kill(c, "SIGKILL");
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
