/**
 * Run the whole marketplace on one machine: the gateway under `wrangler dev` (local D1 and Durable Objects), a house
 * node and a community node connected over the real node protocol, and a signed-in test account with an API key.
 *
 *   npm run dev:stack                                   # stub engines
 *   CUSP_ENGINE=http://127.0.0.1:18080 CUSP_ENGINE_MODEL=qwen3-8b npm run dev:stack   # house node on a real engine
 *
 * Then open http://127.0.0.1:<port>/playground. Keys and state live under api/.wrangler/dev-stack (gitignored).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ed25519 } from "@noble/curves/ed25519";
import { Keypair } from "@solana/web3.js";

import { encodeBase58 } from "@cusp/sdk/base58";
import { seedFromSecretKey } from "@cusp/sdk/receipt-v1";

import { startSimNode } from "../test/e2e/node-sim";

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const STATE = join(API_DIR, ".wrangler/dev-stack");
const PORT = Number(process.env.CUSP_PORT ?? 18787);
const BASE = `http://127.0.0.1:${PORT}`;
const ENGINE = process.env.CUSP_ENGINE ?? "stub";
const ENGINE_MODEL = process.env.CUSP_ENGINE_MODEL ?? "stub";
const QWEN8B_Q4 = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

type Keys = Record<"gateway" | "house" | "houseNode" | "community" | "communityNode" | "wallet", number[]> & { session: string; admin: string };

function loadKeys(): Keys {
  const f = join(STATE, "keys.json");
  if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8")) as Keys;
  mkdirSync(STATE, { recursive: true });
  const kp = () => Array.from(Keypair.generate().secretKey);
  const k: Keys = { gateway: kp(), house: kp(), houseNode: kp(), community: kp(), communityNode: kp(), wallet: kp(), session: hex(Keypair.generate().secretKey.slice(0, 32)), admin: hex(Keypair.generate().secretKey.slice(0, 16)) };
  writeFileSync(f, JSON.stringify(k), { mode: 0o600 });
  return k;
}

async function waitFor(url: string, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function main(): Promise<void> {
  const k = loadKeys();
  const pub = (s: number[]) => Keypair.fromSecretKey(Uint8Array.from(s)).publicKey.toBase58();
  const offer = (priceIn: string, priceOut: string) => ({ priceIn, priceOut, priceCached: String(BigInt(priceIn) / 2n), version: 1 });
  const house = [
    { provider: pub(k.house), name: "cusp-house", operator: "cusp", status: "active", signers: [pub(k.houseNode)], offers: { "qwen/qwen3-8b": offer("50000", "150000") } },
    { provider: pub(k.community), name: "community-1", operator: "independent", status: "probation", signers: [pub(k.communityNode)], offers: { "qwen/qwen3-8b": offer("40000", "120000"), "qwen/qwen3-4b": offer("20000", "60000") } },
  ];
  const mig = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "cusp-api", "--local", "--persist-to", STATE], { cwd: API_DIR, encoding: "utf8", env: { ...process.env, CI: "1" } });
  if (mig.status !== 0) throw new Error(`migrations failed: ${mig.stderr || mig.stdout}`);
  const vars = { GATEWAY_KEY: hex(Uint8Array.from(k.gateway).slice(0, 32)), SESSION_SECRET: k.session, ADMIN_TOKEN: k.admin, HOUSE_PROVIDERS: JSON.stringify(house) };
  const dev = spawn("npx", ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", STATE, ...Object.entries(vars).flatMap(([n, v]) => ["--var", `${n}:${v}`])], { cwd: API_DIR, env: { ...process.env, CI: "1" }, stdio: ["ignore", "inherit", "inherit"] });
  const stop = () => {
    dev.kill("SIGINT");
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await waitFor(`${BASE}/`, 120_000);

  const ws = BASE.replace("http", "ws");
  const log = (who: string) => (s: string) => console.log(`[${who}] ${s}`);
  const nodes = [
    startSimNode({ gateway: ws, key: seedFromSecretKey(Uint8Array.from(k.houseNode)), provider: pub(k.house), engine: ENGINE, models: [{ id: "qwen/qwen3-8b", engineModel: ENGINE_MODEL, manifestRoot: QWEN8B_Q4, quantization: "int4" }], gpuClass: ENGINE === "stub" ? null : "local-gpu", capacity: 2, log: log("house") }),
    startSimNode({ gateway: ws, key: seedFromSecretKey(Uint8Array.from(k.communityNode)), provider: pub(k.community), engine: "stub", models: [{ id: "qwen/qwen3-8b", engineModel: "stub", manifestRoot: QWEN8B_Q4, quantization: "int4" }], capacity: 4, log: log("community") }),
  ];
  await Promise.all(nodes.map((n) => n.welcomed));

  const wallet = Keypair.fromSecretKey(Uint8Array.from(k.wallet));
  const ch = (await (await fetch(`${BASE}/v1/auth/challenge`, { method: "POST", body: JSON.stringify({ wallet: wallet.publicKey.toBase58() }) })).json()) as { message: string; token: string };
  const signature = encodeBase58(ed25519.sign(new TextEncoder().encode(ch.message), wallet.secretKey.slice(0, 32)));
  const { session } = (await (await fetch(`${BASE}/v1/auth/verify`, { method: "POST", body: JSON.stringify({ ...ch, signature }) })).json()) as { session: string };
  const { key } = (await (await fetch(`${BASE}/v1/keys`, { method: "POST", headers: { authorization: `Bearer ${session}` }, body: JSON.stringify({ name: "dev-stack" }) })).json()) as { key: string };
  writeFileSync(join(STATE, "api-key.txt"), `${key}\n`, { mode: 0o600 });

  console.log(`
CUSP dev stack is up.
  playground   ${BASE}/playground#key=${key}
  OpenAI base  ${BASE}/v1
  API key      ${key}   (also in .wrangler/dev-stack/api-key.txt)
  house node   ${ENGINE === "stub" ? "stub engine" : `${ENGINE} (${ENGINE_MODEL})`}, cusp-house
  community    stub engine, community-1 (probation)

  curl ${BASE}/v1/chat/completions -H "authorization: Bearer ${key}" -H 'content-type: application/json' \\
    -d '{"model":"qwen/qwen3-8b","messages":[{"role":"user","content":"hello"}],"provider":{"only":["cusp-house"]}}'
`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
