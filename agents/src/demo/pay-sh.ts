/**
 * pay.sh against CUSP, end to end on local validators (driven by scripts/pay-sh-demo.sh):
 *
 *   1. a house buyer stocks claims on the local CUSP stack and serves an OpenAI-compatible upstream;
 *   2. `pay gate api distribution/pay/cusp-gate.yml` puts an x402 `upto` 402 front door in front of it, settling on a
 *      second local validator that runs the mainnet payment-channels binary with USDC at the mainnet address;
 *   3. an unpaid request gets a 402 with the challenge; `pay curl` pays it and gets the completion plus the CUSP
 *      receipt; the client is charged exactly the metered tokens at the listed rate;
 *   4. `pay mcp` (the MCP server that `pay claude` and `pay codex` inject) does the same through its `curl` tool.
 *
 * pay's wallets live in a throwaway HOME under --work with freshly generated test keys; nothing reads or writes the
 * user's pay or Solana configuration, and nothing goes to mainnet or to pay's hosted sandbox.
 *
 *   tsx src/demo/pay-sh.ts --stack STACK_JSON --pay-rpc URL --mint-authority KEYPAIR --pay-bin PATH --work DIR
 *     [--gate-port 18402] [--house-port 18300] [--evidence FILE]
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Connection, createCuspClient, HEADERS, Keypair, keypairWallet, MAINNET_USDC_MINT, verifyReceipt, type PublicKey, type SignedReceipt } from "@cusp/sdk";
import { airdrop, loadKeypair, mintLocalUsdc } from "@cusp/sdk/node";
import { getAssociatedTokenAddressSync } from "@cusp/sdk/payment-channels";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { CuspBuyer } from "../buyer";
import { startHouseBuyer, stockHouse } from "../pay/house-buyer";

const MODEL = "cusp-stub/llama-3.1-8b-instruct";
/** The rate in distribution/pay/cusp-gate.yml: $0.50 per 1M tokens, prompt and completion alike. */
const MICRO_USD_PER_TOKEN_X1M = 500_000n;
const GATE_YML = fileURLToPath(new URL("../../../distribution/pay/cusp-gate.yml", import.meta.url));

const arg = (k: string, d?: string): string => {
  const i = process.argv.indexOf(`--${k}`);
  const v = i >= 0 ? process.argv[i + 1] : d;
  if (v === undefined) throw new Error(`missing --${k}`);
  return v;
};
const log = (s: string) => console.log(`[pay-sh] ${s}`);
const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
const expect = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
};

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes: Uint8Array): string {
  let n = BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);
  let s = "";
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = `1${s}`;
  }
  return s;
}

/** pay's accounts file (v2) with ephemeral test keys: the gate's operator, and the client on localnet and devnet. */
function writePayAccounts(home: string, operator: Keypair, client: Keypair) {
  const entry = (k: Keypair) =>
    [`      keystore: ephemeral`, `      auth_required: false`, `      pubkey: ${k.publicKey.toBase58()}`, `      secret_key_b58: ${base58(k.secretKey)}`, `      created_at: ${new Date().toISOString().replace(/\.\d+Z$/, "Z")}`].join("\n");
  const dir = join(home, ".config", "pay");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // The gate settles on `localnet`. An x402 challenge names its network by CAIP-2 id and x402 has no localnet id, so
  // the client reads the challenge as devnet; PAY_RPC_URL still sends every client transaction to the local validator.
  writeFileSync(
    join(dir, "accounts.yml"),
    `version: 2\naccounts:\n  localnet:\n    gateway:\n${entry(operator)}\n    default:\n${entry(client)}\n  devnet:\n    default:\n${entry(client)}\n`,
    { mode: 0o600 },
  );
}

async function usdcOf(conn: Connection, owner: PublicKey): Promise<bigint> {
  const b = await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(MAINNET_USDC_MINT, owner, true)).catch(() => null);
  return b ? BigInt(b.value.amount) : 0n;
}

async function waitFor(url: string, ms: number, proc: ChildProcess): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (proc.exitCode !== null) throw new Error(`pay gate exited with ${proc.exitCode}`);
    const ok = await fetch(url).then((r) => r.ok).catch(() => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

/** Refuses to start when something already listens on the gate port: a stale gate would answer for this run. */
function assertPortFree(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", () => reject(new Error(`127.0.0.1:${port} is already in use (a pay gate left from an earlier run?); free it or pass --gate-port`)));
    srv.listen(port, "127.0.0.1", () => srv.close(() => resolve()));
  });
}

/**
 * Stops a process started with `detached: true` and everything in its process group. `pay gate` forks the server that
 * listens and ignores SIGTERM, so signalling only the spawned pid leaves the server running: send SIGTERM to the group,
 * then SIGKILL if any member is left after `ms`.
 */
async function stopGroup(p: ChildProcess, ms = 3_000): Promise<void> {
  if (p.pid === undefined) return;
  const signal = (sig: NodeJS.Signals | 0) => {
    try {
      process.kill(-p.pid!, sig);
      return true;
    } catch {
      return false; // ESRCH: nothing left in the group
    }
  };
  if (!signal("SIGTERM")) return;
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (!signal(0)) return;
  signal("SIGKILL");
}

function run(cmd: string, args: string[], env: Record<string, string>, timeoutMs: number): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    const t = setTimeout(() => p.kill("SIGTERM"), timeoutMs);
    p.on("close", (status) => {
      clearTimeout(t);
      resolve({ status, stdout, stderr });
    });
  });
}

const decode = (b64: string | null) => (b64 ? JSON.parse(Buffer.from(b64, "base64").toString("utf8")) : null);

async function main() {
  const stack = JSON.parse(readFileSync(arg("stack"), "utf8")) as { rpc: string; gateway: string; faucet: string; programId: string };
  const payRpc = arg("pay-rpc");
  const payBin = arg("pay-bin");
  const work = arg("work");
  const gatePort = Number(arg("gate-port", "18402"));
  const housePort = Number(arg("house-port", "18300"));
  const home = join(work, "pay-home");
  mkdirSync(join(work, "logs"), { recursive: true });
  const payConn = new Connection(payRpc, "confirmed");
  const mintAuthority = loadKeypair(arg("mint-authority"));

  log("wallets: pay operator and pay client (ephemeral test keys), funded on the payment-channels validator");
  const operator = Keypair.generate();
  const payer = Keypair.generate();
  writePayAccounts(home, operator, payer);
  await airdrop(payConn, mintAuthority.publicKey, 10);
  for (const k of [operator, payer]) await airdrop(payConn, k.publicKey, 10);
  await mintLocalUsdc(payConn, mintAuthority, MAINNET_USDC_MINT, payer.publicKey, 20_000_000n);
  await mintLocalUsdc(payConn, mintAuthority, MAINNET_USDC_MINT, operator.publicKey, 0n);
  // pay gate checks the operator's balance at finalized commitment before it serves.
  await payConn.getBalance(operator.publicKey, "finalized").then(async (b) => {
    for (let i = 0; b === 0 && i < 60; i++) {
      await new Promise((r) => setTimeout(r, 500));
      b = await payConn.getBalance(operator.publicKey, "finalized");
    }
  });

  log("house buyer: buys claims on CUSP and serves them as an OpenAI-compatible upstream");
  const house = Keypair.generate();
  const fr = await fetch(stack.faucet, { method: "POST", body: JSON.stringify({ owner: house.publicKey.toBase58(), usdc: 50, sol: 2 }) });
  if (!fr.ok) throw new Error(`faucet: ${await fr.text()}`);
  const buyer = new CuspBuyer({ client: createCuspClient({ connection: new Connection(stack.rpc, "confirmed"), wallet: keypairWallet(house) }), gatewayUrl: stack.gateway });
  const channel = await stockHouse(buyer, MODEL, 100_000n);
  const upstream = await startHouseBuyer({ buyer, channels: new Map([[MODEL, channel]]), port: housePort, log: (s) => log(`house: ${s}`) });

  const env = { ...process.env, HOME: home, NO_COLOR: "1", PAY_RPC_URL: payRpc, CUSP_HOUSE_URL: upstream.url } as Record<string, string>;
  log(`pay gate on 127.0.0.1:${gatePort} (${GATE_YML})`);
  await assertPortFree(gatePort);
  const gateLog = openSync(join(work, "logs", "pay-gate.log"), "w");
  const gate = spawn(payBin, ["--sandbox", "gate", "api", GATE_YML, "--no-register", "--bind", `127.0.0.1:${gatePort}`], { env, stdio: ["ignore", gateLog, gateLog], detached: true });
  // Detached, so Ctrl-C does not reach it: stop its group on the way out.
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => void stopGroup(gate).finally(() => process.exit(130)));
  const gateUrl = `http://127.0.0.1:${gatePort}`;
  const evidence: Record<string, unknown> = { payCli: spawnSync(payBin, ["--version"], { encoding: "utf8" }).stdout.trim(), model: MODEL, houseChannel: channel };
  try {
    await waitFor(`${gateUrl}/v1/models`, 60_000, gate);
    const body = { model: MODEL, messages: [{ role: "user", content: "What is CUSP, in one line?" }], max_tokens: 48 };

    // 1. Unpaid: a 402 with an x402 upto offer in USDC.
    const unpaid = await fetch(`${gateUrl}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const challenge = decode(unpaid.headers.get("payment-required"));
    const offer = challenge?.accepts?.[0];
    expect("unpaid request is answered 402 Payment Required", unpaid.status === 402, unpaid.status);
    expect("the challenge offers x402 upto in USDC", offer?.scheme === "upto" && offer?.asset === MAINNET_USDC_MINT.toBase58(), offer);
    evidence.challenge = { status: unpaid.status, x402Version: challenge?.x402Version, scheme: offer?.scheme, network: offer?.network, asset: offer?.asset, ceilingMicroUsdc: offer?.amount, withdrawDelaySecs: offer?.extra?.withdrawDelay };

    // 2. pay curl pays it.
    const before = { payer: await usdcOf(payConn, payer.publicKey), operator: await usdcOf(payConn, operator.publicKey) };
    // Async: the house buyer runs in this process and must keep answering while pay curl waits on it.
    const curl = await run(payBin, ["curl", "-sS", "-i", "-X", "POST", `${gateUrl}/v1/chat/completions`, "-H", "content-type: application/json", "-d", JSON.stringify(body)], env, 120_000);
    const out = curl.stdout ?? "";
    const [head, ...rest] = out.split(/\r?\n\r?\n/);
    const status = Number(/^HTTP\/[\d.]+ (\d+)/.exec(head)?.[1] ?? 0);
    const header = (n: string) => new RegExp(`^${n}: (.*)$`, "im").exec(head)?.[1]?.trim() ?? null;
    expect("pay curl gets 200 after paying", status === 200, { status, exit: curl.status, stderr: curl.stderr?.slice(-600), head: head.slice(0, 300) });
    if (status !== 200) throw new Error("pay curl did not get through; see above");
    const completion = JSON.parse(rest.join("\n\n")) as { usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number }; choices: { message: { content: string } }[] };
    const receipt = decode(header(HEADERS.receipt)) as SignedReceipt;
    const settlement = decode(header("payment-response"));
    expect("the response carries a CUSP receipt that verifies", verifyReceipt(receipt, { model: MODEL, responseText: completion.choices[0].message.content }).ok);
    expect("the house verified the provider receipt against the chain", header("x-cusp-receipt-verified") === "true");
    await new Promise((r) => setTimeout(r, 3_000));
    const after = { payer: await usdcOf(payConn, payer.publicKey), operator: await usdcOf(payConn, operator.publicKey) };
    const paid = before.payer - after.payer;
    const received = after.operator - before.operator;
    const metered = (BigInt(completion.usage.total_tokens) * MICRO_USD_PER_TOKEN_X1M + 999_999n) / 1_000_000n;
    expect("the client paid only the metered tokens at $0.50/1M, not the ceiling", paid > 0n && paid <= metered && paid >= metered - 1n, { paid, metered, tokens: completion.usage.total_tokens });
    expect("the gate's operator received what the client paid", received === paid, { received, paid });
    evidence.payCurl = { status, usage: completion.usage, paidMicroUsdc: paid.toString(), operatorReceivedMicroUsdc: received.toString(), settlement, receiptProvider: receipt.receipt.provider, cuspChannel: header(HEADERS.paidChannel) };

    // 3. pay mcp: the server `pay claude` / `pay codex` inject, through its curl tool.
    const mcp = new Client({ name: "cusp-pay-sh-demo", version: "0" });
    await mcp.connect(new StdioClientTransport({ command: payBin, args: ["mcp"], env, stderr: "ignore" }));
    try {
      const tools = (await mcp.listTools()).tools.map((t) => t.name);
      expect("pay mcp offers its curl tool", tools.includes("curl"), tools);
      const r = await mcp.callTool({ name: "curl", arguments: { url: `${gateUrl}/v1/chat/completions`, method: "POST", headers: { "content-type": "application/json" }, body: { ...body, messages: [{ role: "user", content: "Asked through pay mcp." }] } } });
      const txt = (r.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n");
      const j = JSON.parse(txt.slice(txt.indexOf("{"))) as { object: string; cusp?: { receipt?: SignedReceipt } };
      expect("pay mcp's curl tool pays and returns the CUSP completion with its receipt", r.isError !== true && j.object === "chat.completion" && !!j.cusp?.receipt, txt.slice(0, 300));
      evidence.payMcp = { tools, object: j.object, receiptProvider: j.cusp?.receipt?.receipt.provider };
    } finally {
      await mcp.close();
    }
  } finally {
    await stopGroup(gate);
    await upstream.close();
  }
  evidence.checks = checks;
  const passed = checks.filter((c) => c.ok).length;
  console.log(`\n${passed} of ${checks.length} checks passed`);
  if (process.argv.includes("--evidence")) writeFileSync(arg("evidence"), JSON.stringify(evidence, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  process.exit(passed === checks.length ? 0 : 1);
}

await main();
