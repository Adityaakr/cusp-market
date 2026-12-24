/**
 * The marketplace on one machine: the real gateway (`api/` under `wrangler dev`, with local storage), real provider
 * nodes (`node/`), and a signed-in buyer with an API key. Engines are whatever URLs the caller gives, normally stubs.
 *
 * It runs from a copy of api/wrangler.jsonc without the `ai` and `ratelimits` bindings, so it needs no Cloudflare
 * account and a burst measures the gateway and not its 120-requests-a-minute limit.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { generateKey } from "@cusp/node/src/keys";
import { runNode, type RunningNode } from "@cusp/node/src/runner";
import { encodeBase58 } from "@cusp/sdk/base58";
import { signDetached } from "@cusp/sdk/receipt-v1";

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../api");
const WRANGLER = join(API_DIR, "node_modules/.bin/wrangler");
/** Qwen3-8B Q4_K_M in the gateway's catalogue: the stub nodes are listed under it, on this machine only. */
export const LOCAL_MODEL = { id: "qwen/qwen3-8b", manifestRoot: "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6", quantization: "int4" };
export const LOCAL_OFFER = { priceIn: "50000", priceOut: "150000", priceCached: "25000", version: 1 };

export interface StackNode {
  name: string;
  engineUrl: string;
  engineModel: string;
  capacity: number;
}

export interface Stack {
  url: string;
  apiKey: string;
  nodes: RunningNode[];
  stop(): Promise<void>;
}

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

function finished(p: ChildProcess): Promise<{ code: number | null; output: string }> {
  let output = "";
  p.stdout?.on("data", (d) => (output += d));
  p.stderr?.on("data", (d) => (output += d));
  return new Promise((resolve) => {
    p.once("error", (e) => resolve({ code: null, output: e.message }));
    p.once("close", (code) => resolve({ code, output }));
  });
}

/** Strip whole-line comments; wrangler.jsonc has no others. */
const parseJsonc = (s: string) => JSON.parse(s.replace(/^\s*\/\/.*$/gm, "")) as Record<string, unknown>;

export async function startStack(nodes: StackNode[], log: (s: string) => void = () => undefined): Promise<Stack> {
  const dir = mkdtempSync(join(tmpdir(), "cusp-bench-"));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const keys = nodes.map(() => ({ provider: generateKey(), receipt: generateKey() }));
  const wallet = generateKey();

  const cfg = parseJsonc(readFileSync(join(API_DIR, "wrangler.jsonc"), "utf8"));
  delete cfg.$schema;
  delete cfg.ai;
  delete cfg.ratelimits;
  delete cfg.triggers;
  cfg.main = join(API_DIR, String(cfg.main));
  cfg.d1_databases = (cfg.d1_databases as Record<string, unknown>[]).map((d) => ({ ...d, migrations_dir: join(API_DIR, String(d.migrations_dir)) }));
  cfg.vars = {
    ...(cfg.vars as object),
    STARTER_CREDIT_MICRO: "1000000000",
    DAILY_SPEND_CAP_MICRO: "1000000000",
    GATEWAY_KEY: hex(generateKey().seed),
    SESSION_SECRET: hex(generateKey().seed),
    HOUSE_PROVIDERS: JSON.stringify(nodes.map((n, i) => ({ provider: keys[i]!.provider.publicKey, name: n.name, operator: "independent", status: "active", signers: [keys[i]!.receipt.publicKey], offers: { [LOCAL_MODEL.id]: LOCAL_OFFER } }))),
  };
  const config = join(dir, "wrangler.json");
  writeFileSync(config, JSON.stringify(cfg), { mode: 0o600 });

  const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
  const common = ["--config", config, "--persist-to", join(dir, "state")];
  // Not spawnSync: it would freeze the stub engines and any replay running in this process.
  const mig = await finished(spawn(WRANGLER, ["d1", "migrations", "apply", "cusp-api", "--local", ...common], { cwd: API_DIR, env, stdio: ["ignore", "pipe", "pipe"] }));
  if (mig.code !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`gateway migrations failed: ${mig.output.slice(-2000)}`);
  }

  let devLog = "";
  const dev: ChildProcess = spawn(WRANGLER, ["dev", "--port", String(port), "--ip", "127.0.0.1", ...common], { cwd: API_DIR, env, stdio: ["ignore", "pipe", "pipe"] });
  dev.stdout?.on("data", (d) => (devLog += d));
  dev.stderr?.on("data", (d) => (devLog += d));
  const running: RunningNode[] = [];
  const stop = async () => {
    for (const n of running) await n.stop();
    if (dev.exitCode === null) {
      const exited = new Promise<void>((r) => dev.once("exit", () => r()));
      dev.kill("SIGINT");
      await Promise.race([exited, sleep(10_000).then(() => dev.kill("SIGKILL"))]);
    }
    rmSync(dir, { recursive: true, force: true });
  };

  try {
    await until(async () => (await fetch(`${url}/`)).ok, 90_000, () => `the gateway did not start:\n${devLog.slice(-2000)}`, () => dev.exitCode !== null);
    for (const [i, n] of nodes.entries()) {
      running.push(
        runNode({
          home: null,
          receiptKey: keys[i]!.receipt,
          engineCheckMs: 0,
          log: (s) => log(`${n.name}: ${s}`),
          config: {
            v: 1,
            api: url,
            provider: keys[i]!.provider.publicKey,
            authorityKeyPath: null,
            receiptKeyPath: "",
            engine: { kind: "openai-compatible", url: n.engineUrl, version: null },
            gpuClass: null,
            capacity: n.capacity,
            statusPort: 0,
            rpc: null,
            createdAt: new Date().toISOString(),
            models: [{ ...LOCAL_MODEL, kvCacheDtype: null, contextLength: 32768, maxOutput: 8192, supports: { tools: false, json: false, reasoning: false, logprobs: false }, engineModel: n.engineModel, repo: null, commit: null, file: null, source: "operator", weightsChecked: null }],
          },
        }),
      );
    }
    await until(
      async () => {
        const r = (await (await fetch(`${url}/v1/models/${LOCAL_MODEL.id}/endpoints`)).json()) as { data: { routable: boolean }[] };
        return r.data.filter((e) => e.routable).length === nodes.length;
      },
      30_000,
      () => `the nodes did not become routable: ${running.map((n) => JSON.stringify(n.state().link)).join(" ")}`,
    );

    const post = async <T>(path: string, body: unknown, bearer?: string): Promise<T> => {
      const r = await fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`POST ${path}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
      return (await r.json()) as T;
    };
    const ch = await post<{ message: string; token: string }>("/v1/auth/challenge", { wallet: wallet.publicKey });
    const signature = encodeBase58(Buffer.from(signDetached(wallet, new TextEncoder().encode(ch.message)), "hex"));
    const { session } = await post<{ session: string }>("/v1/auth/verify", { ...ch, signature });
    const { key } = await post<{ key: string }>("/v1/keys", { name: "cusp-bench" }, session);
    return { url, apiKey: key, nodes: running, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

async function until(ready: () => Promise<boolean>, ms: number, why: () => string, dead: () => boolean = () => false): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end && !dead()) {
    if (await ready().catch(() => false)) return;
    await sleep(250);
  }
  throw new Error(why());
}
