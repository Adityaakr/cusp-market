/**
 * A new provider's whole first day on a clean machine profile, with nobody restarting or refreshing anything:
 *
 *   install → quickstart (stub engine) → login --pubkey → register (signed by the wallet) → admission → serve paid
 *   requests → vouchers → re-price → settle → withdraw → restart → stop
 *
 * Everything is the real thing except the model and the chain's location: `cusp-node` in a throwaway HOME, the
 * gateway under `wrangler dev`, and a local validator with the CUSP program (the devnet binary) and the payment-channels
 * program. The dashboard is what the site runs: its API client and its poller (lib/cusp), which here, as in the
 * browser, only re-read when their timer or `rev` says so. After every step the test waits until the CLI, the gateway
 * and the dashboard say the same, and records how long each took. Nothing goes to devnet or mainnet.
 *
 *   npx tsx test/live/new-provider-localnet.ts [report.md]
 *   CUSP_NODE_BINARY=/path/cusp-node-darwin-arm64 npx tsx test/live/new-provider-localnet.ts   # a release binary
 *
 * Program binaries as in journey-localnet.ts (CUSP_V2_SO, CUSP_SF_SO, default ~/.cache/cusp).
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ed25519 } from "@noble/curves/ed25519";
import { createAssociatedTokenAccountIdempotent, createMint, getAccount, getAssociatedTokenAddressSync, mintTo } from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, sendAndConfirmTransaction, Transaction } from "@solana/web3.js";

import { encodeBase58 } from "@cusp/sdk/base58";
import { sha256Hex } from "@cusp/sdk/receipt-v1";
import { PAYMENT_CHANNELS_MAINNET_SO_SHA256, PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER } from "@cusp/sdk/payment-channels";
import { CUSP_V2_PROGRAM_ID, CuspProgramClient, DEVNET_PARAMS, LICENCE } from "@cusp/sdk/program";

import { CuspApi } from "../../../lib/cusp/api";
import type { ApiAdmission, ApiProviderActivity, ApiProviderDetail, ApiProviderLive } from "../../../lib/cusp/api-types";
import { poll, type PollWindow } from "../../../lib/cusp/poll";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const API_DIR = join(ROOT, "api");
const WRANGLER = join(API_DIR, "node_modules/.bin/wrangler");
const CHANNELS = "CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX";
const SF_SO = process.env.CUSP_SF_SO ?? join(homedir(), ".cache/cusp", `payment_channels-${PAYMENT_CHANNELS_MAINNET_SO_SHA256}.so`);
const V2_SO = process.env.CUSP_V2_SO ?? join(homedir(), ".cache/cusp", "cusp-v2-devnet.so");
const PORT = Number(process.env.CUSP_LIVE_PORT ?? 29200);
const RPC = `http://127.0.0.1:${PORT}`;
const GW = `http://127.0.0.1:${PORT + 300}`;
const ENGINE = `http://127.0.0.1:${PORT + 301}`;
const MODEL = "qwen/qwen3-8b";
const QWEN8B_Q4 = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const REPORT = process.argv[2];
/** How often the provider pages ask (components/app/provider/useProvider.tsx, LIVE_MS). */
const LIVE_MS = 5_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const usdc = (micro: string | bigint) => (Number(micro) / 1e6).toFixed(6);
const children: ChildProcess[] = [];
const rows: { step: string; cli: string; gateway: string; dashboard: string; secs: { cli: number; gateway: number; dashboard: number } }[] = [];

/** Wait for `read` to give a value; the error names what never happened. */
async function until<T>(what: string, secs: number, read: () => Promise<T | null | undefined | false> | T | null | undefined | false): Promise<T> {
  const end = Date.now() + secs * 1000;
  let last: unknown;
  do {
    try {
      const v = await read();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(250);
  } while (Date.now() < end);
  throw new Error(`not within ${secs} s: ${what}${last ? ` (${String(last)})` : ""}`);
}

/**
 * One step: after `act`, each view must reach the expected state by itself. A view returns the sentence for the report
 * once it shows the state. All three start counting when `act` is done.
 */
async function step(name: string, secs: number, act: () => Promise<unknown>, see: Record<"cli" | "gateway" | "dashboard", () => Promise<string | false | null | undefined> | string | false | null | undefined>): Promise<void> {
  await act();
  const t0 = Date.now();
  const got = await Promise.all((["cli", "gateway", "dashboard"] as const).map(async (k) => ({ k, text: await until(`${name}: ${k}`, secs, see[k]), secs: (Date.now() - t0) / 1000 })));
  const of = (k: string) => got.find((g) => g.k === k)!;
  rows.push({ step: name, cli: of("cli").text, gateway: of("gateway").text, dashboard: of("dashboard").text, secs: { cli: of("cli").secs, gateway: of("gateway").secs, dashboard: of("dashboard").secs } });
  console.log(`✓ ${name}  (${got.map((g) => `${g.k} ${g.secs.toFixed(1)} s`).join(", ")})`);
}

function child(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; log?: (s: string) => void } = {}): ChildProcess {
  const c = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  c.stdout!.on("data", (d) => opts.log?.(String(d)));
  c.stderr!.on("data", (d) => opts.log?.(String(d)));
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

/** The provider pages as a browser tab keeps them: a poll of /live, and the heavier reads only when `rev` moves. */
class Dashboard {
  live: ApiProviderLive | null = null;
  activity: ApiProviderActivity | null = null;
  detail: ApiProviderDetail | null = null;
  admission: ApiAdmission[] = [];
  reads = 0;
  private stop: () => void;
  constructor(readonly provider: string) {
    const api = new CuspApi(GW);
    const tick = async () => {
      const l = (await api.live(provider)).data;
      const moved = l?.rev !== this.live?.rev;
      this.live = l;
      if (moved) {
        this.reads++;
        [this.activity, this.detail, this.admission] = await Promise.all([api.activity(provider).then((r) => r.data, () => null), api.provider(provider).then((r) => r.data, () => null), api.admission(provider).then((r) => r.data, () => [])]);
      }
      return true;
    };
    void tick();
    const none = { addEventListener: () => {}, removeEventListener: () => {} };
    this.stop = poll(tick, LIVE_MS, { ...none, document: { visibilityState: "visible", ...none }, setTimeout, clearTimeout: (t) => clearTimeout(t as NodeJS.Timeout) } as PollWindow);
  }
  node(signer: string) {
    return this.live?.nodes.find((n) => n.node === signer);
  }
  close() {
    this.stop();
  }
}

async function main(): Promise<void> {
  for (const f of [SF_SO, V2_SO]) assert.ok(existsSync(f), `missing program binary ${f}; see journey-localnet.ts`);
  const tmp = mkdtempSync(join(tmpdir(), "cusp-new-provider-"));
  const HOME = join(tmp, "home");
  const nodeDir = join(HOME, ".cusp", "node");
  const bin = join(HOME, ".cusp", "bin", "cusp-node");
  mkdirSync(dirname(bin), { recursive: true });
  // A clean profile: nothing of this machine's CUSP settings, engines or keys is visible to the CLI.
  const env: NodeJS.ProcessEnv = { HOME, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, CUSP_API: GW, CUSP_RPC: RPC, CUSP_APP_URL: "https://cusp.fi" };
  const kp = () => Keypair.generate();
  const [admin, treasury, router, gateway, verifier, wallet, buyer] = [kp(), kp(), kp(), kp(), kp(), kp(), kp()];
  let nodeLog = "";
  let gwLog = "";
  const dashboards: Dashboard[] = [];

  const cli = (...args: string[]) =>
    new Promise<{ code: number | null; out: string; err: string }>((done) => {
      const c = spawn(bin, args, { env, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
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
  type CliStatus = { config: { provider: string }; state: { pid: number; provider: string; signer: string; link: { phase: string; status: string | null }; today: { requests: number } } };
  const status = async () => JSON.parse((await ok("status", "--json")).out) as CliStatus;

  try {
    /* ---------- the world: chain, gateway, engine (started together) ---------- */
    child("solana-test-validator", ["--reset", "--quiet", "--ledger", join(tmp, "ledger"), "--rpc-port", String(PORT), "--faucet-port", String(PORT + 2), "--gossip-port", String(PORT + 3), "--dynamic-port-range", `${PORT + 4}-${PORT + 200}`, "--bpf-program", CHANNELS, SF_SO, "--upgradeable-program", CUSP_V2_PROGRAM_ID.toBase58(), V2_SO, admin.publicKey.toBase58()]);
    child(process.execPath, [join(ROOT, "node/install/test/stub-engine.mjs"), "--port", String(PORT + 301)]);
    const persist = join(tmp, "gateway");
    const migrated = new Promise<void>((done, fail) => {
      const m = child(WRANGLER, ["d1", "migrations", "apply", "cusp-api", "--local", "--persist-to", persist], { cwd: API_DIR, env: { ...process.env, CI: "1" }, log: (s) => (gwLog += s) });
      m.on("exit", (c) => (c === 0 ? done() : fail(new Error(`migrations failed\n${gwLog}`))));
    });
    const conn = new Connection(RPC, "confirmed");
    await until("validator", 60, async () => !!(await conn.getLatestBlockhash()));
    await Promise.all([admin, treasury, wallet].map(async (k) => conn.confirmTransaction(await conn.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL), "confirmed")));
    const mint = await createMint(conn, admin, admin.publicKey, null, 6, undefined, { commitment: "confirmed" });
    const program = new CuspProgramClient(conn);
    const send = async (tx: Transaction, ...signers: Keypair[]) => sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
    await send(new Transaction().add(await program.initConfig(admin.publicKey, mint, admin.publicKey, { operator: admin.publicKey, attestors: [admin.publicKey], claimVerifier: admin.publicKey, pauser: admin.publicKey }, DEVNET_PARAMS)), admin);
    await send(new Transaction().add(await program.registerModel(admin.publicKey, { manifestRoot: QWEN8B_Q4, slug: MODEL, hfRepo: "Qwen/Qwen3-8B-GGUF", hfCommit: "0".repeat(40), weightsRoot: QWEN8B_Q4, licenceClass: LICENCE.permissive, quantization: "int4" })), admin);
    const fund = async (owner: PublicKey, micro: bigint) => {
      const ata = await createAssociatedTokenAccountIdempotent(conn, admin, mint, owner, { commitment: "confirmed" });
      await mintTo(conn, admin, mint, ata, admin, micro, [], { commitment: "confirmed" });
      return ata;
    };
    await fund(treasury.publicKey, 100_000_000n);
    const walletAta = await fund(wallet.publicKey, 11_000_000n);

    await migrated;
    const seed = (k: Keypair) => hex(k.secretKey.slice(0, 32));
    const vars = {
      GATEWAY_KEY: seed(gateway), ROUTER_KEY: seed(router), TREASURY_KEY: seed(treasury), SESSION_SECRET: hex(kp().secretKey.slice(0, 32)), ADMIN_TOKEN: "local", HOUSE_PROVIDERS: "[]", VERIFIER_KEYS: verifier.publicKey.toBase58(),
      SOLANA_RPC_URL: RPC, LEG2_MINT: mint.toBase58(), PAYMENT_MINTS: mint.toBase58(), PC_TREASURY_OWNER: PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER.toBase58(), PAYMENTS_OPS_INTERVAL_SECS: "60",
    };
    child(WRANGLER, ["dev", "--local", "--port", String(PORT + 300), "--ip", "127.0.0.1", "--persist-to", persist, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd: API_DIR, env: { ...process.env, CI: "1" }, log: (s) => (gwLog += s) });
    await until("gateway", 60, async () => (await fetch(`${GW}/`)).ok);
    console.log("  chain, gateway and stub engine are up");

    /* ---------- 1. install ---------- */
    if (process.env.CUSP_NODE_BINARY) copyFileSync(resolve(process.env.CUSP_NODE_BINARY), bin);
    else writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${join(ROOT, "node/install/bin/run.mjs")}" "$@"\n`);
    chmodSync(bin, 0o755);
    const version = (await ok("version")).out.trim();

    /* ---------- 2. quickstart: a node with its own new wallet ---------- */
    let first = "";
    let signer = "";
    let pid = 0;
    const connected = (d: () => Dashboard, st: string) => () => {
      const n = d().node(signer);
      return n?.connected && n.phase === "serving" && d().live?.status === st && `Nodes: ${n.phase}, status ${st}`;
    };
    const gwNode = async (p: string, st: string) => {
      const v = await get<{ connected: boolean; status: string; provider?: string; endpoints?: { routable: boolean; reason: string | null }[] }>(`/v1/node/status?signer=${signer}`);
      const l = await get<ApiProviderLive>(`/v1/providers/${p}/live`);
      return v.connected && v.status === st && l.nodes.some((n) => n.node === signer && n.connected) && `connected, ${st}`;
    };
    const cliNode = async (p: string, st: string) => {
      const s = await status();
      return s.state.provider === p && s.state.link.phase === "connected" && s.state.link.status === st && `connected as ${p.slice(0, 6)}…, ${st} (pid ${s.state.pid})`;
    };
    let d1: Dashboard;
    await step(
      "install and quickstart",
      45,
      async () => {
        child(bin, ["quickstart", "--yes", "--engine-url", ENGINE, "--no-service", "--no-register"], { env, log: (s) => (nodeLog += s) });
        await until("quickstart writes the config and starts the node", 45, () => existsSync(join(nodeDir, "state.json")));
        const s = await status();
        [first, signer, pid] = [s.config.provider, s.state.signer, s.state.pid];
        dashboards.push((d1 = new Dashboard(first)));
      },
      { cli: () => cliNode(first, "unregistered"), gateway: () => gwNode(first, "unregistered"), dashboard: () => connected(() => d1, "unregistered")() },
    );

    /* ---------- 3. login: the owner's wallet, by address ---------- */
    const me = wallet.publicKey.toBase58();
    // The dashboard is already open for that wallet, showing "no provider yet".
    const d = new Dashboard(me);
    dashboards.push(d);
    let said = "";
    await step(
      "login --pubkey",
      20,
      async () => {
        said = (await ok("login", "--pubkey", me)).out;
        assert.match(said, new RegExp(`the running node \\(pid ${pid}\\) took the new settings: connected as provider ${me}, gateway status unregistered`));
      },
      {
        cli: () => cliNode(me, "unregistered"),
        gateway: async () => (await gwNode(me, "unregistered")) && !(await get<ApiProviderLive>(`/v1/providers/${first}/live`)).nodes.length && "moved to the new wallet, gone from the old one",
        dashboard: () => connected(() => d, "unregistered")() && !d1.live!.nodes.length && "new wallet: node connected; old wallet: no node",
      },
    );
    d1!.close();

    /* ---------- 4. register: the CLI prints the transactions, the wallet signs them ---------- */
    const sign = async (out: string) => {
      const steps = (JSON.parse(out) as { steps: { what: string; unsigned: string }[] }).steps;
      assert.ok(steps.length && steps.every((s) => s.unsigned));
      for (const s of steps) {
        const tx = Transaction.from(Buffer.from(s.unsigned, "base64"));
        tx.partialSign(wallet);
        await conn.confirmTransaction(await conn.sendRawTransaction(tx.serialize()), "confirmed");
      }
    };
    const prices = ["--price-in", "200", "--price-out", "600"];
    const offerIn = () => d.detail?.endpoints[0]?.pricing?.provider_prompt;
    await step(
      "register, signed in the wallet",
      45,
      async () => {
        const text = (await ok("register", ...prices, "--stake", "10")).out;
        assert.match(text, /unsigned, sign with your wallet and send/);
        assert.ok(text.includes(`https://cusp.fi/app/provider?provider=${me}&node=${signer}`), `the output names the app page\n${text}`);
        await sign((await ok("register", ...prices, "--stake", "10", "--json")).out);
      },
      {
        cli: () => cliNode(me, "probation"),
        gateway: async () => {
          const l = await get<ApiProviderLive>(`/v1/providers/${me}/live`);
          return l.registered && l.nodes[0]?.routes?.[0]?.routable && (await gwNode(me, "probation")) && "registered, endpoint routable";
        },
        dashboard: () => connected(() => d, "probation")() && d.detail?.endpoints[0]?.routable && !!offerIn() && "Activity: 1 of 1 routable, price shown",
      },
    );

    /* ---------- 5. admission: the verifier's report and its status on chain ---------- */
    const report = async (items: unknown[]) => {
      const body = JSON.stringify({ items });
      const [ts, nonce] = [Math.floor(Date.now() / 1000), hex(kp().secretKey.slice(0, 16))];
      const sig = hex(ed25519.sign(new TextEncoder().encode(["cusp.verifier.v1", "POST", "/v1/verifier/reports", ts, nonce, sha256Hex(new TextEncoder().encode(body))].join("\n")), verifier.secretKey.slice(0, 32)));
      const r = await fetch(`${GW}/v1/verifier/reports`, { method: "POST", body, headers: { "x-cusp-verifier": `v1 signer=${verifier.publicKey.toBase58()} ts=${ts} nonce=${nonce} sig=${sig}` } });
      assert.equal(r.status, 200, await r.text());
    };
    await step(
      "admission",
      15,
      async () => {
        await send(new Transaction().add(await program.setProviderStatus(admin.publicKey, wallet.publicKey, "probation", "0".repeat(64))), admin);
        await report([{ kind: "admission", id: `adm-${me}-1`, at: Date.now(), provider: me, signer, model: MODEL, manifestRoot: QWEN8B_Q4, passed: true, checks: [{ name: "streaming answer and receipt", ok: true, detail: "the receipt matches the relayed bytes" }] }]);
      },
      {
        cli: async () => /^PASS\s+qwen\/qwen3-8b/m.test((await ok("checks")).out) && "checks: PASS",
        gateway: async () => !!(await get<ApiProviderLive>(`/v1/providers/${me}/live`)).admission_at && "report stored",
        dashboard: () => d.admission[0]?.passed && "Nodes: admission passed",
      },
    );

    /* ---------- 6. a buyer pays for requests ---------- */
    const post = async <T>(path: string, body: unknown, token?: string) => {
      const r = await fetch(`${GW}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
      const t = await r.text();
      assert.ok(r.ok, `${path}: ${r.status} ${t}`);
      return JSON.parse(t) as T;
    };
    const ch = await post<{ message: string; token: string }>("/v1/auth/challenge", { wallet: buyer.publicKey.toBase58() });
    const { session } = await post<{ session: string }>("/v1/auth/verify", { ...ch, signature: encodeBase58(ed25519.sign(new TextEncoder().encode(ch.message), buyer.secretKey.slice(0, 32))) });
    const { key } = await post<{ key: string }>("/v1/keys", { name: "e2e" }, session);
    let sent = 0;
    const buy = async (n: number) => {
      for (let i = 0; i < n; i++) await post("/v1/chat/completions", { model: MODEL, max_tokens: 32, messages: [{ role: "user", content: `paid request ${++sent}` }] }, key);
    };
    const live = () => get<ApiProviderLive>(`/v1/providers/${me}/live`);
    const N = 6;
    await step("serve paid requests", 15, () => buy(N), {
      cli: async () => {
        const n = (await status()).state.today.requests;
        return n === N && `${n} requests today`;
      },
      gateway: async () => {
        const a = await get<ApiProviderActivity>(`/v1/providers/${me}/activity`);
        const n = a.hours.reduce((t, h) => t + h.ok, 0);
        return n === N && BigInt(a.earnings.today_micro) > 0n && `${n} answered, ${usdc(a.earnings.today_micro)} USDC earned`;
      },
      dashboard: () => {
        const n = d.activity?.hours.reduce((t, h) => t + h.ok, 0);
        return n === N && BigInt(d.activity!.earnings.today_micro) > 0n && `Activity: ${n} requests, ${usdc(d.activity!.earnings.today_micro)} USDC today`;
      },
    });

    /* ---------- 7. earnings: a payout channel opens and the voucher covers everything served ---------- */
    type Earned = { total: string; unsettled: string; channels: Record<string, unknown> };
    const earned = async () => JSON.parse((await ok("earnings", "--json")).out) as Earned;
    let total = "";
    await step("earnings and voucher", 75, async () => undefined, {
      cli: async () => {
        const e = await earned();
        return BigInt(e.total) > 0n && BigInt(e.total) === BigInt((await live()).earnings.voucher_micro ?? "0") && `voucher ${usdc((total = e.total))} USDC`;
      },
      gateway: async () => {
        const l = await live();
        return l.earnings.voucher_micro && l.earnings.unvouchered_micro === "0" && `voucher ${usdc(l.earnings.voucher_micro)} USDC, nothing left without one`;
      },
      dashboard: () => {
        const e = d.live?.earnings;
        return e?.voucher_micro && e.unsettled_micro === e.voucher_micro && d.activity?.earnings.today_micro === e.voucher_micro && `Earnings: ${usdc(e.unsettled_micro)} USDC not yet settled`;
      },
    });
    assert.equal(total, d.activity!.earnings.today_micro, "the voucher is exactly what the pages call earned");

    /* ---------- 8. a new price, with the node serving ---------- */
    const before = offerIn();
    await step("re-price, signed in the wallet", 80, async () => sign((await ok("offer", "--price-in", "300", "--price-out", "900", "--json")).out), {
      cli: async () => /offer\s+qwen\/qwen3-8b: active v2/.test((await ok("status", "--chain")).out) && (await status()).state.pid === pid && "status --chain: active v2, same process",
      gateway: async () => {
        const e = (await get<{ endpoints: { pricing: { provider_prompt: string } }[] }>(`/v1/providers/${me}`)).endpoints[0]!;
        return e.pricing.provider_prompt !== before && `price in ${e.pricing.provider_prompt}`;
      },
      dashboard: () => !!offerIn() && offerIn() !== before && "Activity: new price shown",
    });

    /* ---------- 9. settle: the voucher becomes USDC in the wallet ---------- */
    const payer = join(tmp, "wallet.json");
    writeFileSync(payer, JSON.stringify([...wallet.secretKey]), { mode: 0o600 });
    const local = ["--rpc", RPC, "--cluster", "localnet-mainnet-binary"];
    await step(
      "settle",
      15,
      async () => {
        const r = JSON.parse((await ok("settle", ...local, "--fee-payer", payer, "--json")).out) as { settledAfterMicro: string }[];
        assert.equal(r[0]!.settledAfterMicro, total);
        assert.equal((await getAccount(conn, walletAta, "confirmed")).amount, 1_000_000n + BigInt(total), "the wallet holds what it did not stake plus exactly the voucher");
      },
      {
        cli: async () => (await earned()).unsettled === "0" && "earnings: nothing unsettled",
        gateway: async () => {
          const e = (await live()).earnings;
          return e.settled_micro === total && e.unsettled_micro === "0" && `settled ${usdc(e.settled_micro)} USDC`;
        },
        dashboard: () => d.live?.earnings.settled_micro === total && d.live.earnings.unsettled_micro === "0" && `Earnings: settled ${usdc(total)} USDC, 0 to settle`,
      },
    );

    /* ---------- 10. withdraw ---------- */
    const to = kp().publicKey;
    await step(
      "withdraw",
      20,
      async () => {
        const refused = await cli("withdraw", "--to", to.toBase58());
        assert.ok(refused.code !== 0 && /does not hold the provider authority key/.test(refused.err), refused.err);
        // The same wallet, now with its key: the running node takes it without dropping its connection.
        assert.match((await ok("login", "--keypair", payer)).out, new RegExp(`pid ${pid}\\) took the new settings: connected as provider ${me}, gateway status probation`));
        await ok("withdraw", ...local, "--mint", mint.toBase58(), "--to", to.toBase58(), "--json");
        assert.equal((await getAccount(conn, getAssociatedTokenAddressSync(mint, to, true), "confirmed")).amount, 1_000_000n + BigInt(total));
      },
      { cli: () => cliNode(me, "probation"), gateway: () => gwNode(me, "probation"), dashboard: () => connected(() => d, "probation")() },
    );

    /* ---------- 11. restart, then more traffic ---------- */
    await step(
      "restart, then serve again",
      20,
      async () => {
        const out = (await ok("restart")).out;
        assert.match(out, new RegExp(`pid ${pid}\\) restarted: connected as provider ${me}`));
        await until("routable after the restart", 15, async () => (await live()).nodes[0]?.routes?.[0]?.routable);
        await buy(2);
      },
      {
        cli: async () => (await status()).state.today.requests === N + 2 && `${N + 2} requests today`,
        gateway: async () => {
          const e = (await live()).earnings;
          return BigInt(e.voucher_micro ?? "0") > BigInt(total) && e.unvouchered_micro === "0" && `voucher grew to ${usdc(e.voucher_micro!)} USDC`;
        },
        dashboard: () => d.activity?.hours.reduce((t, h) => t + h.ok, 0) === N + 2 && BigInt(d.live!.earnings.unsettled_micro) > 0n && `Activity: ${N + 2} requests; Earnings: ${usdc(d.live!.earnings.unsettled_micro)} USDC to settle`,
      },
    );

    /* ---------- 12. stop ---------- */
    await step("stop", 15, async () => void process.kill(pid, "SIGTERM"), {
      cli: async () => (await status()).state.link.phase === "stopped" && "stopped",
      gateway: async () => !(await live()).nodes[0]!.connected && "offline, not routed",
      dashboard: () => d.node(signer)?.phase === "offline" && "Nodes: offline",
    });

    const md = [
      `cusp-node ${version}${process.env.CUSP_NODE_BINARY ? " (release binary)" : " (from source)"}, ${new Date().toISOString()}. The provider pages re-read their heavier data ${d.reads} times in the whole run.`,
      "",
      "| Step | CLI | Gateway | Dashboard | Seconds until all three agreed |",
      "|---|---|---|---|---|",
      ...rows.map((r) => `| ${r.step} | ${r.cli} | ${r.gateway} | ${r.dashboard} | ${r.secs.cli.toFixed(1)} / ${r.secs.gateway.toFixed(1)} / ${r.secs.dashboard.toFixed(1)} |`),
      "",
    ].join("\n");
    if (REPORT) writeFileSync(REPORT, md);
    console.log(`\n${md}`);
  } catch (e) {
    console.error(`--- node\n${nodeLog.slice(-3500)}\n--- gateway\n${gwLog.replace(/\x1b\[[0-9;]*m/g, "").split("\n").filter((l) => !/ (200|101) /.test(l)).join("\n").slice(-2500)}`);
    if (existsSync(nodeDir)) console.error(`--- ${nodeDir}: ${readdirSync(nodeDir).join(", ")}`);
    throw e;
  } finally {
    dashboards.forEach((x) => x.close());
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
