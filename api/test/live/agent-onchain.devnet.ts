/**
 * Agents on chain, end to end on devnet (docs/agent-wallets.md): this gateway on the Workers runtime with local D1 and
 * a simulated provider node, and the real Solana Agent Registry, payment-channels program and test USDC on devnet.
 *
 * The owner's wallet registers an agent, opens a channel the agent's key signs for, and the agent buys inference with
 * its own signature: from the channel, and from the owner's credits. The owner then changes a rule, and every way to pay
 * is refused until they sign the new rules. A second agent is registered and revoked.
 *
 *   CUSP_IT_OWNER=/path/to/funded-devnet-keypair.json CUSP_IT_AGENTS=/path/to/dir npx tsx test/live/agent-onchain.devnet.ts
 *
 * The owner needs about 0.05 SOL and 1 of the settlement mint. CUSP_IT_AGENTS keeps the agents' keys, outside the
 * repository. The public devnet RPC answers 403 to the Workers runtime, so on devnet give the gateway another one with
 * CUSP_IT_GATEWAY_RPC. Optional: CUSP_IT_RPC (default the public devnet RPC), CUSP_IT_OUT (evidence JSON, public values only),
 * CUSP_E2E_PORT, CUSP_IT_CLOSE=1 (close the budget at the end on devnet too). It refuses any cluster but devnet and a
 * local validator, which scripts/agent-registry.sh --buyers starts with the same programs; there the owner is funded by the run (CUSP_IT_MINT).
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ed25519 } from "@noble/curves/ed25519";
import { Connection, Keypair, PublicKey, sendAndConfirmTransaction, SystemProgram, Transaction } from "@solana/web3.js";
import { AGENT_REGISTRY_8004_DEVNET, MAINNET_GENESIS_HASH, parseRegistration, policyHash, registrationAccounts, type AgentPolicy } from "@cusp/sdk/agent-onchain";
import { encodeBase58 } from "@cusp/sdk/base58";
import { seedFromSecretKey } from "@cusp/sdk/receipt-v1";
import { CuspSession } from "@cusp/sdk/session";

import { TREASURY_OWNER } from "../../src/payments/channels";
import { signRequest } from "../../src/payments/request-auth";
import { associatedTokenAddress, createAtaIdempotentIx, JsonRpc, keySigner, sendAndConfirm } from "../../src/payments/solana";
import { startSimNode } from "../e2e/node-sim";
import { mintToIx } from "../payments/localnet-kit";

const RPC = process.env.CUSP_IT_RPC ?? "https://api.devnet.solana.com";
const GATEWAY_RPC = process.env.CUSP_IT_GATEWAY_RPC ?? RPC;
const API_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = Number(process.env.CUSP_E2E_PORT ?? 18798);
const BASE = `http://127.0.0.1:${PORT}`;
const QWEN = "qwen/qwen3-8b";
const QWEN8B_Q4 = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const DEPOSIT = "1000000";
const { CUSP_IT_OWNER, CUSP_IT_AGENTS } = process.env;
if (!CUSP_IT_OWNER || !CUSP_IT_AGENTS) {
  console.error("set CUSP_IT_OWNER to a funded devnet keypair file and CUSP_IT_AGENTS to a directory for the agents' keys");
  process.exit(2);
}
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
/** An explorer link on devnet; a local validator has none, so the bare id. */
const explorer = (kind: "address" | "tx", id: string) => (new URL(RPC).hostname === "127.0.0.1" ? id : `https://explorer.solana.com/${kind}/${id}?cluster=devnet`);
type Json = Record<string, any>;

async function fundLocally(owner: Keypair, mint: string): Promise<void> {
  const rpc = new JsonRpc(RPC);
  const key = keySigner(owner.secretKey.slice(0, 32));
  await rpc.confirm(await rpc.requestAirdrop(key.publicKey, 1e9));
  // Where a closed channel pays out: these accounts exist on devnet.
  const vault = /"PAYMENTS_VAULT": "(\w+)"/.exec(readFileSync(join(API_DIR, "wrangler.jsonc"), "utf8"))![1]!;
  await sendAndConfirm(rpc, key, [TREASURY_OWNER.mainnet, vault].map((o) => createAtaIdempotentIx(key.publicKey, o, mint)));
  await sendAndConfirm(rpc, key, [createAtaIdempotentIx(key.publicKey, key.publicKey, mint), mintToIx(mint, associatedTokenAddress(mint, key.publicKey), key.publicKey, 5_000_000n)]);
}

async function main(): Promise<void> {
  const conn = new Connection(RPC, "confirmed");
  const local = new URL(RPC).hostname === "127.0.0.1";
  const genesis = await conn.getGenesisHash();
  if (genesis === MAINNET_GENESIS_HASH || (!local && genesis !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG")) throw new Error("refusing to run: the RPC is not devnet");
  const owner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(CUSP_IT_OWNER!, "utf8")) as number[]));
  if (local && process.env.CUSP_IT_MINT) await fundLocally(owner, process.env.CUSP_IT_MINT);
  mkdirSync(CUSP_IT_AGENTS!, { recursive: true, mode: 0o700 });
  const newAgent = (name: string) => {
    const k = Keypair.generate();
    writeFileSync(join(CUSP_IT_AGENTS!, `${name}-${k.publicKey.toBase58()}.json`), JSON.stringify([...k.secretKey]), { mode: 0o600 });
    return k;
  };
  const out: Json = { at: new Date().toISOString(), cluster: local ? "localnet" : "devnet", registry_program: AGENT_REGISTRY_8004_DEVNET, owner: owner.publicKey.toBase58() };
  const step = (name: string, v: unknown = true) => {
    out[name] = v;
    if (process.env.CUSP_IT_OUT) writeFileSync(process.env.CUSP_IT_OUT, JSON.stringify(out, null, 2));
    console.log(`✓ ${name}${v === true ? "" : ` ${JSON.stringify(v)}`}`);
  };

  if (await fetch(`${BASE}/`).then(() => true, () => false)) throw new Error(`port ${PORT} is already in use; set CUSP_E2E_PORT`);
  const persist = mkdtempSync(join(tmpdir(), "cusp-agent-devnet-"));
  const [house, node, lifecycle, operator] = [Keypair.generate(), Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const seed = (k: Keypair) => hex(k.secretKey.slice(0, 32));
  const mig = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "cusp-api", "--local", "--persist-to", persist], { cwd: API_DIR, encoding: "utf8", env: { ...process.env, CI: "1" } });
  if (mig.status !== 0) throw new Error(`migrations failed: ${mig.stderr || mig.stdout}`);
  const vars = {
    GATEWAY_KEY: seed(Keypair.generate()),
    ROUTER_KEY: seed(Keypair.generate()),
    SESSION_SECRET: seed(Keypair.generate()),
    LIFECYCLE_KEY: seed(lifecycle),
    OPERATOR_KEY: seed(operator),
    SOLANA_RPC_URL: GATEWAY_RPC,
    // The local validator runs the mainnet build of the channels program, which has its own treasury compiled in.
    ...(local ? { PC_TREASURY_OWNER: TREASURY_OWNER.mainnet } : {}),
    HOUSE_PROVIDERS: JSON.stringify([{ provider: house.publicKey.toBase58(), name: "cusp-house", operator: "cusp", status: "active", signers: [node.publicKey.toBase58()], offers: { [QWEN]: { priceIn: "50000", priceOut: "150000", priceCached: "25000", version: 1 } } }]),
  };
  const dev = spawn("npx", ["wrangler", "dev", "--local", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd: API_DIR, env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  dev.stdout.on("data", (d) => (log += d));
  dev.stderr.on("data", (d) => (log += d));
  let sim: { close(): void } | null = null;
  try {
    for (let i = 0; !(await fetch(`${BASE}/`).then((r) => r.ok, () => false)); i++) {
      if (i > 180) throw new Error("the gateway did not start");
      await new Promise((r) => setTimeout(r, 500));
    }
    const s = startSimNode({ gateway: BASE.replace("http", "ws"), key: seedFromSecretKey(node.secretKey), provider: house.publicKey.toBase58(), engine: "stub", models: [{ id: QWEN, engineModel: "stub", manifestRoot: QWEN8B_Q4, quantization: "int4" }], capacity: 4 });
    sim = s;
    await s.welcomed;

    const post = async (path: string, body: unknown, headers: Record<string, string> = {}, method = "POST"): Promise<{ status: number; json: Json }> => {
      const r = await fetch(`${BASE}${path}`, { method, headers: { "x-cusp-traffic": "internal", ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
      return { status: r.status, json: (await r.json()) as Json };
    };
    const ch = (await post("/v1/auth/challenge", { wallet: owner.publicKey.toBase58() })).json;
    const session = (await post("/v1/auth/verify", { ...ch, signature: encodeBase58(ed25519.sign(new TextEncoder().encode(ch.message), owner.secretKey.slice(0, 32))) })).json.session as string;
    const asOwner = async (path: string, body: unknown = {}, method = "POST") => {
      const r = await post(path, body, { authorization: `Bearer ${session}` }, method);
      if (r.status >= 400) throw new Error(`${path}: ${r.status} ${JSON.stringify(r.json)}`);
      return r.json;
    };
    /** What the wallet does with a transaction from the gateway: sign it (after the agent's key, when it needs it) and send. */
    const send = async (tx: Json, ...cosigners: Keypair[]) => {
      const t = Transaction.from(Buffer.from(tx.transaction, "base64"));
      assert.deepEqual(tx.signers, [owner, ...cosigners].map((k) => k.publicKey.toBase58()));
      t.partialSign(...cosigners, owner);
      const signature = await conn.sendRawTransaction(t.serialize());
      const r = await conn.confirmTransaction({ signature, blockhash: t.recentBlockhash!, lastValidBlockHeight: tx.lastValidBlockHeight }, "confirmed");
      if (r.value.err) throw new Error(`${signature}: ${JSON.stringify(r.value.err)}`);
      return signature;
    };
    const register = async (name: string, rules: AgentPolicy) => {
      const key = await asOwner("/v1/keys", { name, ...rules });
      const agent = newAgent(name);
      const at = `/v1/keys/${key.prefix}/onchain`;
      const agent_key = agent.publicKey.toBase58();
      const signature = await send(await asOwner(`${at}/register`, { agent_key }), agent);
      return { key: key.key as string, prefix: key.prefix as string, at, agent, agent_key, signature, view: await asOwner(`${at}/confirm`, { agent_key, signature }) };
    };

    const rules: AgentPolicy = { request_cap_micro: "1000", daily_cap_micro: "200000", total_cap_micro: "1000000", allowed_models: [QWEN], min_tier: "signed", rate_limit_per_min: 60 };
    const a = await register("research-agent", rules);
    assert.equal(a.view.onchain.state, "active");
    // Read straight from devnet, without the gateway.
    const read = async (agent: string) => parseRegistration(agent, (await conn.getMultipleAccountsInfo(registrationAccounts(agent).map((x) => new PublicKey(x)))).map((x) => (x ? Uint8Array.from(x.data) : null)));
    const reg = await read(a.agent_key);
    assert.deepEqual([reg?.owner, reg?.role, reg?.agentKey, reg?.policyHash], [owner.publicKey.toBase58(), "buyer", a.agent_key, policyHash(rules)]);
    step("agent registered on the Solana Agent Registry", { agent: a.agent_key, registry_account: a.view.onchain.registry_account, policy_hash: reg?.policyHash, tx: explorer("tx", a.signature), explorer: explorer("address", a.agent_key) });

    const fund = await asOwner(`${a.at}/fund`, { amount_micro: DEPOSIT });
    assert.equal(fund.signer, a.agent_key);
    const fundTx = await send(fund);
    const funded = await asOwner(`${a.at}/confirm`, { channel: fund.channel });
    assert.equal(funded.onchain.channel.deposit_micro, DEPOSIT);
    step("total budget held on chain", { usdc: Number(DEPOSIT) / 1e6, channel: fund.channel, tx: explorer("tx", fundTx), explorer: explorer("address", fund.channel) });

    const chat = { model: QWEN, messages: [{ role: "user" as const, content: "Say hello." }], max_tokens: 32 };
    const body = JSON.stringify(chat);
    const path = "/v1/chat/completions";
    const seedOf = seedFromSecretKey(a.agent.secretKey);
    const wallet = new CuspSession({ baseUrl: BASE, channel: fund.channel, sessionKey: seedOf, depositMicro: BigInt(DEPOSIT) });
    const signed = (b = body) => post(path, b, { "x-cusp-auth": signRequest(seedOf, { method: "POST", path, owner: a.agent_key, channel: null, body: b }) });
    const bearer = () => post(path, body, { authorization: `Bearer ${a.key}` });

    const paid = await wallet.chat(chat);
    assert.ok(paid.check.ok);
    assert.equal(paid.cusp?.countersignature?.channel, fund.channel);
    step("the agent paid from its own channel and checked the receipt", { cost_micro: paid.cusp?.costMicro, request: paid.cusp?.requestId });
    assert.equal((await signed()).status, 200);
    step("a request signed by the agent's key, with no API key, is accepted");
    const header = signRequest(seedOf, { method: "POST", path, owner: a.agent_key, channel: null, body });
    assert.equal((await post(path, body, { "x-cusp-auth": header })).status, 200);
    assert.equal((await post(path, body, { "x-cusp-auth": header })).json.error.code, "replayed");
    assert.equal((await post(path, body.replace("hello", "goodbye"), { "x-cusp-auth": signRequest(seedOf, { method: "POST", path, owner: a.agent_key, channel: null, body }) })).status, 401);
    const stranger = Keypair.generate();
    assert.equal((await post(path, body, { "x-cusp-auth": signRequest(seedFromSecretKey(stranger.secretKey), { method: "POST", path, owner: stranger.publicKey.toBase58(), channel: null, body }) })).json.error.code, "agent_not_registered");
    step("a replay, a changed body and an unregistered key are refused");
    // The owner's rules hold on the channel too, not only its deposit.
    const code = (e: unknown) => (e as { code?: string; body?: Json }).code ?? (e as Error).message;
    const over = await wallet.chat({ ...chat, max_tokens: 8_000 }).then(() => "answered", code);
    assert.match(String(over), /request_cap/);
    step("the per-request rule holds on the channel", String(over));

    // Changed rules are refused everywhere until the owner signs them.
    const changed: AgentPolicy = { ...rules, daily_cap_micro: "150000", approval_above_micro: "20" };
    const edited = await asOwner(`/v1/keys/${a.prefix}`, { daily_cap_micro: changed.daily_cap_micro, approval_above_micro: changed.approval_above_micro }, "PATCH");
    assert.equal(edited.onchain.state, "policy_hash_mismatch");
    for (const [name, r] of [["signed", await signed()], ["API key", await bearer()]] as const) {
      assert.deepEqual([r.status, r.json.error.code], [403, "policy_hash_mismatch"], name);
      assert.deepEqual([r.json.error.policy_hash, r.json.error.onchain_policy_hash], [policyHash(changed), policyHash(rules)]);
    }
    assert.match(String(await wallet.chat(chat).then(() => "answered", code)), /policy_hash_mismatch/);
    step("rules the owner has not signed are refused", { code: "policy_hash_mismatch", rules_here: policyHash(changed), signed_on_chain: policyHash(rules) });
    const updateTx = await send(await asOwner(`${a.at}/policy`));
    assert.equal((await asOwner(`${a.at}/confirm`)).onchain.state, "active");
    assert.equal((await signed()).status, 200);
    assert.equal((await bearer()).status, 200);
    assert.ok((await wallet.chat(chat)).check.ok);
    step("signed on chain, the new rules run", { tx: explorer("tx", updateTx), policy_hash: (await read(a.agent_key))?.policyHash });

    // Above the ask-above amount the owner decides, on the channel too. Raising the amount would need their signature; an
    // allowance does not, and is charged what the channel was billed.
    const dear = { ...chat, max_tokens: 400 };
    assert.match(String(await wallet.chat(dear).then(() => "answered", code)), /approval_required/);
    const get = async (p: string) => (await post(p, undefined, { authorization: `Bearer ${session}` }, "GET")).json;
    const waiting = (await get("/v1/approvals?status=pending")).data as Json[];
    assert.equal(waiting.length, 1);
    const similar = await post(`/v1/approvals/${waiting[0]!.id}/approve`, { ask_above_micro: "1000" }, { authorization: `Bearer ${session}` });
    assert.deepEqual([similar.status, similar.json.error.code], [409, "rules_signed_onchain"]);
    assert.equal((await get("/v1/approvals?status=pending")).data.length, 1, "still waiting");
    const needed = BigInt(waiting[0]!.needed_micro);
    await asOwner(`/v1/keys/${a.prefix}/allowance`, { amount_micro: (needed + 5n).toString(), minutes: 5 });
    const allowed = await wallet.chat(dear);
    assert.ok(allowed.check.ok);
    assert.equal(allowed.cusp?.countersignature?.channel, fund.channel);
    const allowance = async () => ((await get("/v1/keys")).data as Json[]).find((k) => k.prefix === a.prefix)!.allowance as Json;
    for (let i = 0; i < 30 && (await allowance()).used_micro === "0"; i++) await new Promise((r) => setTimeout(r, 100));
    const used = await allowance();
    assert.deepEqual([used.used_micro, used.left_micro], [allowed.cusp?.costMicro, (needed + 5n - BigInt(allowed.cusp!.costMicro)).toString()]);
    assert.equal((await get("/v1/approvals?status=pending")).data.length, 0);
    const none = await asOwner(`/v1/keys/${a.prefix}/allowance`, undefined, "DELETE");
    assert.deepEqual([none.allowance, none.onchain.state], [null, "active"], "an allowance is not a rule, so nothing needs signing");
    assert.match(String(await wallet.chat(dear).then(() => "answered", code)), /approval_required/);
    step("an allowance covers what the agent pays from its own channel", { allowance_micro: used.amount_micro, used_micro: used.used_micro });

    const log1 = await fetch(`${BASE}/v1/keys/${a.prefix}/activity`, { headers: { authorization: `Bearer ${session}` } }).then((r) => r.json() as Promise<Json>);
    assert.ok(log1.refusals.some((r: Json) => r.code === "policy_hash_mismatch"));
    const pub = await fetch(`${BASE}/v1/agents/${a.agent_key}`).then((r) => r.json() as Promise<Json>);
    assert.equal(pub.spend.receipts, log1.requests.filter((r: Json) => r.receipt_hash).length);
    assert.equal(pub.spend.receipts_micro, pub.spend.total_micro, "credits and channel together are what the receipts add up to");
    assert.equal(policyHash(pub.rules), pub.registry.onchain_policy_hash);
    assert.equal((await fetch(`${BASE}/v1/agents/${a.agent_key}/outcomes`).then((r) => r.json() as Promise<Json>)).count, 0);
    step("the public record matches the receipts and the chain", { receipts: pub.spend.receipts, spent_micro: pub.spend.total_micro, channel_spent_micro: pub.registry.channel.spent_micro });

    // On devnet the budget stays open, as the example to look at, unless CUSP_IT_CLOSE is set.
    if (local || process.env.CUSP_IT_CLOSE) {
      // The owner takes back what the agent did not spend. CUSP pays the fee, so its throwaway key needs a little SOL.
      const feeTx = new Transaction().add(SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: lifecycle.publicKey, lamports: 10_000_000 }));
      await sendAndConfirmTransaction(conn, feeTx, [owner], { commitment: "confirmed" });
      const ata = new PublicKey(associatedTokenAddress(funded.onchain.channel.mint, owner.publicKey.toBase58()));
      const held = async () => BigInt((await conn.getTokenAccountBalance(ata, "confirmed")).value.amount);
      const before = await held();
      const spentThere = BigInt(pub.registry.channel.spent_micro);
      assert.equal((await asOwner("/v1/account/channel/close", { channel: fund.channel })).closed, true);
      const back = (await held()) - before;
      // A session buyer's last answer is served ahead of its voucher, so CUSP can claim up to that much less than was spent.
      assert.ok(back >= BigInt(DEPOSIT) - spentThere && back <= BigInt(DEPOSIT), `returned ${back}`);
      const after = (await asOwner(`${a.at}/confirm`)).onchain.channel;
      assert.notEqual(after?.status, "open");
      step("the budget closed and the rest returned to the owner", { returned_micro: back.toString(), status: after?.status });
    }

    // A second agent takes 0.01 to 0.026 SOL. Devnet SOL is scarce, so a short wallet stops here and says so.
    const left = await conn.getBalance(owner.publicKey);
    step("lamports left after the first agent", left);
    const enough = left >= 30_000_000;
    if (enough) {
      // A second agent, revoked: here at once, then on chain for good.
      const b = await register("revoked-agent", { request_cap_micro: "5000" });
      const seedB = seedFromSecretKey(b.agent.secretKey);
      const asB = () => post(path, body, { "x-cusp-auth": signRequest(seedB, { method: "POST", path, owner: b.agent_key, channel: null, body }) });
      assert.equal((await asB()).status, 200);
      const revokeTx = await send(await asOwner(`${b.at}/revoke`));
      assert.equal((await read(b.agent_key))?.revoked, true);
      assert.equal((await asOwner(`${b.at}/confirm`)).onchain.state, "revoked");
      // Revoked on chain alone is enough: the key here was never touched.
      assert.deepEqual([(await asB()).status, (await asB()).json.error.code], [401, "agent_revoked"]);
      step("an agent revoked on chain is refused", { agent: b.agent_key, tx: explorer("tx", revokeTx), explorer: explorer("address", b.agent_key) });
    }

    step("owner lamports left", await conn.getBalance(owner.publicKey));
    console.log(`agents on chain, ${out.cluster}: ${enough ? "all checks passed" : "the first agent's checks passed; revoking was NOT checked, the owner had too little SOL for a second agent"}`);
  } catch (e) {
    console.error(log.split("\n").filter((l) => /error|^rpc |✘/i.test(l)).slice(-10).join("\n"));
    throw e;
  } finally {
    sim?.close();
    dev.kill("SIGINT");
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
