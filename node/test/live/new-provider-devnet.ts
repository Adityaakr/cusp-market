/**
 * A new provider's first day on DEVNET, against the live gateway (api.cusp.fi), with nobody restarting or refreshing:
 *
 *   install (install.sh, signature checked) → quickstart (stub engine) → login --pubkey → devnet funds from the
 *   provider faucet → register (signed by the wallet) → admission → paid requests → voucher → re-price → settle →
 *   withdraw → restart → stop, then the offer is closed so no buyer is routed to the stub afterwards.
 *
 * The node is the released cusp-node in a throwaway HOME; the wallet, the buyer and the withdrawal address are fresh
 * keypairs. The model is a stub engine, so the node is priced above the live providers and every paid request names
 * it (`provider.only`): no buyer of the network is routed to it by price. The dashboard is the site's own API client
 * and poller (lib/cusp), as a browser tab runs them. After every step the test waits until the CLI, the gateway and
 * the dashboard say the same, and records how long each took. Devnet only: it refuses any other cluster.
 *
 *   npx tsx test/live/new-provider-devnet.ts [report.md]
 *   CUSP_NODE_BINARY=/path/cusp-node npx tsx test/live/new-provider-devnet.ts   # a given binary instead of install.sh
 *
 * Optional: CUSP_API_URL (default https://api.cusp.fi), CUSP_IT_RPC (default the public devnet RPC), CUSP_LIVE_PORT.
 * CUSP_IT_PAYER: a devnet keypair file that is the mint authority of the gateway's test USDC; it funds the buyer with a
 * deposit when the daily credit faucet says no (it is limited per network).
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ed25519 } from "@noble/curves/ed25519";
import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, sendAndConfirmTransaction, SystemProgram, Transaction } from "@solana/web3.js";

import { encodeBase58 } from "@cusp/sdk/base58";

import { CuspApi } from "../../../lib/cusp/api";
import type { ApiProviderActivity, ApiProviderDetail, ApiProviderLive } from "../../../lib/cusp/api-types";
import { poll, type PollWindow } from "../../../lib/cusp/poll";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const GW = process.env.CUSP_API_URL ?? "https://api.cusp.fi";
const RPC = process.env.CUSP_IT_RPC ?? "https://api.devnet.solana.com";
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const PORT = Number(process.env.CUSP_LIVE_PORT ?? 29501);
const ENGINE = `http://127.0.0.1:${PORT}`;
const MODEL = "qwen/qwen3-8b";
const REPORT = process.argv[2];
/** How often the provider pages ask (components/app/provider/useProvider.tsx, LIVE_MS). */
const LIVE_MS = 5_000;
/** About ten times the live providers' price: the router prefers them; our requests name this node. */
const PRICE = ["--price-in", "0.5", "--price-out", "1.5"];
const REPRICE = ["--price-in", "0.6", "--price-out", "1.8"];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usdc = (micro: string | bigint) => (Number(micro) / 1e6).toFixed(6);
const children: ChildProcess[] = [];
const rows: { step: string; cli: string; gateway: string; dashboard: string; secs: { cli: number; gateway: number; dashboard: number } }[] = [];
const notes: string[] = [];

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
    await sleep(500);
  } while (Date.now() < end);
  throw new Error(`not within ${secs} s: ${what}${last ? ` (${String(last)})` : ""}`);
}

async function step(name: string, secs: number, act: () => Promise<unknown>, see: Record<"cli" | "gateway" | "dashboard", () => Promise<string | false | null | undefined> | string | false | null | undefined>): Promise<void> {
  await act();
  const t0 = Date.now();
  const got = await Promise.all((["cli", "gateway", "dashboard"] as const).map(async (k) => ({ k, text: await until(`${name}: ${k}`, secs, see[k]), secs: (Date.now() - t0) / 1000 })));
  const of = (k: string) => got.find((g) => g.k === k)!;
  rows.push({ step: name, cli: of("cli").text, gateway: of("gateway").text, dashboard: of("dashboard").text, secs: { cli: of("cli").secs, gateway: of("gateway").secs, dashboard: of("dashboard").secs } });
  console.log(`✓ ${name}  (${got.map((g) => `${g.k} ${g.secs.toFixed(1)} s`).join(", ")})`);
}

function child(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; log?: (s: string) => void } = {}): ChildProcess {
  const c = spawn(cmd, args, { env: opts.env ?? process.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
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

class Dashboard {
  live: ApiProviderLive | null = null;
  activity: ApiProviderActivity | null = null;
  detail: ApiProviderDetail | null = null;
  admission: { passed: boolean }[] = [];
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
        [this.activity, this.detail, this.admission] = await Promise.all([api.activity(provider).then((r) => r.data, () => null), api.provider(provider).then((r) => r.data, () => null), api.admission(provider).then((r) => r.data as { passed: boolean }[], () => [])]);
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
  const conn = new Connection(RPC, "confirmed");
  if ((await conn.getGenesisHash()) !== DEVNET_GENESIS) throw new Error(`refusing to run: ${RPC} is not devnet`);
  const tmp = mkdtempSync(join(tmpdir(), "cusp-devnet-provider-"));
  const HOME = join(tmp, "home");
  const nodeDir = join(HOME, ".cusp", "node");
  const bin = join(HOME, ".cusp", "bin", "cusp-node");
  mkdirSync(HOME, { recursive: true });
  const env: NodeJS.ProcessEnv = { HOME, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, CUSP_API: GW, CUSP_RPC: RPC };
  const [wallet, buyer] = [Keypair.generate(), Keypair.generate()];
  const me = wallet.publicKey.toBase58();
  let nodeLog = "";
  const dashboards: Dashboard[] = [];
  let pid = 0;
  let registered = false;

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
  const get = async <T>(path: string) => {
    const r = await fetch(`${GW}${path}`, { headers: { "cache-control": "no-cache" } });
    return (await r.json()) as T;
  };
  const post = async <T>(path: string, body: unknown, token?: string) => {
    const r = await fetch(`${GW}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-cusp-traffic": "internal", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    const t = await r.text();
    assert.ok(r.ok, `${path}: ${r.status} ${t}`);
    return JSON.parse(t) as T;
  };
  const signIn = async (k: Keypair) => {
    const ch = await post<{ message: string; token: string }>("/v1/auth/challenge", { wallet: k.publicKey.toBase58() });
    return (await post<{ session: string }>("/v1/auth/verify", { ...ch, signature: encodeBase58(ed25519.sign(new TextEncoder().encode(ch.message), k.secretKey.slice(0, 32))) })).session;
  };
  /** The wallet signs what the CLI printed (the node's receipt key has already signed where it must). */
  const sign = async (out: string) => {
    const steps = (JSON.parse(out) as { steps: { what: string; unsigned: string }[] }).steps;
    assert.ok(steps.length && steps.every((s) => s.unsigned), out);
    const sigs: string[] = [];
    for (const s of steps) {
      const tx = Transaction.from(Buffer.from(s.unsigned, "base64"));
      tx.partialSign(wallet);
      const sig = await conn.sendRawTransaction(tx.serialize());
      const bh = await conn.getLatestBlockhash("confirmed");
      await conn.confirmTransaction({ signature: sig, ...bh }, "confirmed");
      sigs.push(sig);
    }
    return sigs;
  };
  type CliStatus = { config: { provider: string }; state: { pid: number; provider: string; signer: string; link: { phase: string; status: string | null }; today: { requests: number } } };
  const status = async () => JSON.parse((await ok("status", "--json")).out) as CliStatus;
  const live = () => get<ApiProviderLive>(`/v1/providers/${me}/live`);

  try {
    child(process.execPath, [join(ROOT, "node/install/test/stub-engine.mjs"), "--port", String(PORT)]);
    await until("stub engine", 20, async () => (await fetch(`${ENGINE}/v1/models`)).ok);

    /* ---------- 1. install: the released binary, signature checked ---------- */
    if (process.env.CUSP_NODE_BINARY) {
      mkdirSync(dirname(bin), { recursive: true });
      copyFileSync(resolve(process.env.CUSP_NODE_BINARY), bin);
      chmodSync(bin, 0o755);
    } else {
      const out = execFileSync("sh", ["-c", "curl -fsSL https://cusp.fi/install.sh | sh"], { env: { ...env, CUSP_NO_QUICKSTART: "1", CUSP_NO_MODIFY_PATH: "1" }, encoding: "utf8" });
      assert.match(out, /signature verified/, out);
    }
    const version = (await ok("version")).out.trim();
    notes.push(`cusp-node ${version}${process.env.CUSP_NODE_BINARY ? "" : " installed with https://cusp.fi/install.sh (checksum and signature verified)"}`);

    /* ---------- 2. quickstart: a node with its own new wallet ---------- */
    let first = "";
    let signer = "";
    const connected = (d: () => Dashboard, st: string) => () => {
      const n = d().node(signer);
      return n?.connected && n.phase === "serving" && d().live?.status === st && `Nodes: ${n.phase}, status ${st}`;
    };
    const gwNode = async (p: string, st: string) => {
      const v = await get<{ connected: boolean; status: string }>(`/v1/node/status?signer=${signer}`);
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
      60,
      async () => {
        child(bin, ["quickstart", "--yes", "--engine-url", ENGINE, "--no-service", "--no-register"], { env, log: (s) => (nodeLog += s) });
        await until("quickstart writes the config and starts the node", 60, () => existsSync(join(nodeDir, "state.json")));
        const s = await until("the node reports its state", 30, async () => {
          const x = await status();
          return x.state.signer ? x : null;
        });
        [first, signer, pid] = [s.config.provider, s.state.signer, s.state.pid];
        dashboards.push((d1 = new Dashboard(first)));
      },
      { cli: () => cliNode(first, "unregistered"), gateway: () => gwNode(first, "unregistered"), dashboard: () => connected(() => d1, "unregistered")() },
    );

    /* ---------- 3. login: the owner's wallet, by address ---------- */
    const d = new Dashboard(me);
    dashboards.push(d);
    await step(
      "login --pubkey",
      30,
      async () => {
        const said = (await ok("login", "--pubkey", me)).out;
        assert.match(said, new RegExp(`the running node \\(pid ${pid}\\) took the new settings`), said);
      },
      {
        cli: () => cliNode(me, "unregistered"),
        gateway: async () => (await gwNode(me, "unregistered")) && !(await get<ApiProviderLive>(`/v1/providers/${first}/live`)).nodes.length && "moved to the new wallet, gone from the old one",
        dashboard: () => connected(() => d, "unregistered")() && !d1.live!.nodes.length && "new wallet: node connected; old wallet: no node",
      },
    );
    d1!.close();

    /* ---------- 4. devnet funds from the provider faucet (the app's button) ---------- */
    const session = await signIn(wallet);
    const onboarding = () => get<{ fund: { usdc_micro: string; lamports: string; mint: string } | null }>(`/v1/providers/${me}/onboarding`);
    const terms = (await onboarding()).fund;
    assert.ok(terms, "the gateway hands out devnet funds");
    const mint = new PublicKey(terms.mint);
    const held = async () => {
      const [sol, tok] = await Promise.all([conn.getBalance(wallet.publicKey), conn.getParsedTokenAccountsByOwner(wallet.publicKey, { mint })]);
      return { sol, micro: tok.value.reduce((t, a) => t + BigInt((a.account.data as { parsed: { info: { tokenAmount: { amount: string } } } }).parsed.info.tokenAmount.amount), 0n) };
    };
    let funded = { sol: 0, micro: 0n };
    await step(
      "faucet claim",
      60,
      async () => {
        await post(`/v1/providers/${me}/fund`, {}, session);
      },
      {
        cli: async () => {
          funded = await held();
          return funded.micro >= BigInt(terms.usdc_micro) && funded.sol > 0 && `wallet holds ${usdc(funded.micro)} USDC and ${(funded.sol / 1e9).toFixed(3)} SOL`;
        },
        gateway: async () => {
          const r = await fetch(`${GW}/v1/providers/${me}/fund`, { method: "POST", headers: { authorization: `Bearer ${session}` } });
          return r.status === 409 && "fund: already holds enough to register";
        },
        dashboard: () => connected(() => d, "unregistered")() && "Nodes: serving, status unregistered (ready to register)",
      },
    );

    /* ---------- 5. register: the CLI prints the transactions, the wallet signs them ---------- */
    const offerIn = () => d.detail?.endpoints[0]?.pricing?.provider_prompt;
    let regSigs: string[] = [];
    await step(
      "register, signed in the wallet",
      120,
      async () => {
        const text = (await ok("register", ...PRICE)).out;
        assert.match(text, /unsigned, sign with your wallet and send/, text);
        regSigs = await sign((await ok("register", ...PRICE, "--json")).out);
        registered = true;
        await post(`/v1/providers/${me}/sync`, {});
      },
      {
        cli: () => cliNode(me, "probation"),
        gateway: async () => {
          const l = await live();
          return l.registered && l.nodes[0]?.routes?.[0]?.routable && (await gwNode(me, "probation")) && "registered, endpoint routable";
        },
        dashboard: () => connected(() => d, "probation")() && d.detail?.endpoints[0]?.routable && !!offerIn() && "Activity: 1 of 1 routable, price shown",
      },
    );
    notes.push(`register: ${regSigs.join(", ")}`);

    /* ---------- 6. admission: what each view says on devnet ---------- */
    await step("admission", 20, async () => undefined, {
      cli: async () => {
        const r = await cli("checks", "--json");
        const reports = r.code === 0 ? (JSON.parse(r.out) as { passed: boolean }[]) : null;
        return reports && (reports.length ? `checks: ${reports[0]!.passed ? "PASS" : "FAIL"}` : "checks: no admission results yet");
      },
      gateway: async () => {
        const r = await get<{ reports: { passed: boolean }[] }>(`/v1/node/admission?provider=${me}`);
        const at = (await live()).admission_at;
        return r.reports.length ? `report stored (${r.reports[0]!.passed ? "passed" : "failed"})` : !at && "no report";
      },
      dashboard: () => (d.admission.length ? `Nodes: admission ${d.admission[0]!.passed ? "passed" : "failed"}` : "Nodes: no admission result yet"),
    });

    /* ---------- 7. a buyer pays for requests (faucet credits, an API key, this provider named) ---------- */
    const bs = await signIn(buyer);
    const claim = await fetch(`${GW}/v1/credits/faucet`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${bs}` }, body: "{}" });
    notes.push(`buyer credits: faucet ${claim.status}${claim.ok ? "" : ` ${(await claim.text()).slice(0, 120)}`}`);
    if (!claim.ok) {
      if (!process.env.CUSP_IT_PAYER) throw new Error("the credit faucet said no; set CUSP_IT_PAYER to fund the buyer with a deposit");
      const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.CUSP_IT_PAYER, "utf8")) as number[]));
      const dep = await get<{ address: string; mints: { mint: string; tokenAccount: string }[] }>("/v1/credits/deposit");
      const m = dep.mints[0]!;
      const mintKey = new PublicKey(m.mint);
      const ata = getAssociatedTokenAddressSync(mintKey, buyer.publicKey);
      const amount = 200_000n;
      await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: buyer.publicKey, lamports: 5_000_000 }), createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, ata, buyer.publicKey, mintKey), createMintToInstruction(mintKey, ata, payer.publicKey, amount)), [payer]);
      const sig = await sendAndConfirmTransaction(conn, new Transaction().add(createTransferCheckedInstruction(ata, mintKey, new PublicKey(m.tokenAccount), buyer.publicKey, amount, 6)), [buyer]);
      const credited = await until("the deposit is credited", 60, async () => {
        const r = await fetch(`${GW}/v1/credits/deposit`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${bs}` }, body: JSON.stringify({ signature: sig }) });
        return r.ok && ((await r.json()) as { creditedMicro: string }).creditedMicro;
      });
      notes.push(`buyer credits: deposit ${usdc(credited)} test USDC (${sig})`);
    }
    const { key } = await post<{ key: string }>("/v1/keys", { name: "devnet-e2e" }, bs);
    let sent = 0;
    const buy = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const r = await post<{ cusp?: { provider?: string } }>("/v1/chat/completions", { model: MODEL, max_tokens: 32, provider: { only: [me], allow_fallbacks: false }, messages: [{ role: "user", content: `paid request ${++sent}` }] }, key);
        assert.equal(r.cusp?.provider ?? me, me, "served by this node");
      }
    };
    const N = 6;
    await step("serve paid requests", 30, () => buy(N), {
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

    /* ---------- 8. earnings: a payout channel opens and the voucher covers everything served ---------- */
    type Earned = { total: string; unsettled: string };
    const earned = async () => JSON.parse((await ok("earnings", "--json")).out) as Earned;
    let total = "";
    await step("earnings and voucher", 240, async () => undefined, {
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
        return e?.voucher_micro && e.unsettled_micro === e.voucher_micro && `Earnings: ${usdc(e.unsettled_micro)} USDC not yet settled`;
      },
    });

    /* ---------- 9. a new price, with the node serving ---------- */
    const before = offerIn();
    await step(
      "re-price, signed in the wallet",
      120,
      async () => {
        await sign((await ok("offer", ...REPRICE, "--json")).out);
        await post(`/v1/providers/${me}/sync`, {});
      },
      {
        cli: async () => (await status()).state.pid === pid && /active|probation/.test((await ok("status", "--chain")).out) && "status --chain: new offer, same process",
        gateway: async () => {
          const e = (await get<{ endpoints: { pricing: { provider_prompt: string } }[] }>(`/v1/providers/${me}`)).endpoints[0]!;
          return e.pricing.provider_prompt !== before && `price in ${e.pricing.provider_prompt}`;
        },
        dashboard: () => !!offerIn() && offerIn() !== before && "Activity: new price shown",
      },
    );

    /* ---------- 10. settle: the voucher becomes USDC in the wallet ---------- */
    const payer = join(tmp, "wallet.json");
    writeFileSync(payer, JSON.stringify([...wallet.secretKey]), { mode: 0o600 });
    const walletUsdc = async () => (await held()).micro;
    const beforeSettle = await walletUsdc();
    await step(
      "settle",
      60,
      async () => {
        const r = JSON.parse((await ok("settle", "--fee-payer", payer, "--json")).out) as { settledAfterMicro: string; signature?: string }[];
        notes.push(`settle: ${JSON.stringify(r.map((x) => ({ settled: x.settledAfterMicro, sig: x.signature })))}`);
        assert.equal(r[0]!.settledAfterMicro, total);
        await post(`/v1/providers/${me}/sync`, {});
      },
      {
        cli: async () => (await earned()).unsettled === "0" && (await walletUsdc()) === beforeSettle + BigInt(total) && `earnings: nothing unsettled; wallet +${usdc(total)} USDC`,
        gateway: async () => {
          const e = (await live()).earnings;
          return e.settled_micro === total && e.unsettled_micro === "0" && `settled ${usdc(e.settled_micro)} USDC`;
        },
        dashboard: () => d.live?.earnings.settled_micro === total && d.live.earnings.unsettled_micro === "0" && `Earnings: settled ${usdc(total)} USDC, 0 to settle`,
      },
    );

    /* ---------- 11. withdraw ---------- */
    const to = Keypair.generate().publicKey;
    const all = await walletUsdc();
    await step(
      "withdraw",
      60,
      async () => {
        const refused = await cli("withdraw", "--to", to.toBase58());
        assert.ok(refused.code !== 0 && /does not hold the provider authority key/.test(refused.err), refused.err);
        assert.match((await ok("login", "--keypair", payer)).out, new RegExp(`pid ${pid}\\) took the new settings`));
        const w = (await ok("withdraw", "--mint", mint.toBase58(), "--to", to.toBase58(), "--json")).out;
        notes.push(`withdraw: ${w.trim().slice(0, 300)}`);
        const got = await until("the withdrawal lands", 30, async () => {
          const t = await conn.getParsedTokenAccountsByOwner(to, { mint });
          return t.value.length && BigInt((t.value[0]!.account.data as { parsed: { info: { tokenAmount: { amount: string } } } }).parsed.info.tokenAmount.amount);
        });
        assert.equal(got, all, "everything the wallet held arrived");
      },
      { cli: () => cliNode(me, "probation"), gateway: () => gwNode(me, "probation"), dashboard: () => connected(() => d, "probation")() },
    );

    /* ---------- 12. restart, then more traffic ---------- */
    await step(
      "restart, then serve again",
      60,
      async () => {
        assert.match((await ok("restart")).out, /restarted: connected as provider/);
        await until("routable after the restart", 30, async () => (await live()).nodes[0]?.routes?.[0]?.routable);
        await buy(2);
      },
      {
        cli: async () => (await status()).state.today.requests === N + 2 && `${N + 2} requests today`,
        gateway: async () => {
          const a = await get<ApiProviderActivity>(`/v1/providers/${me}/activity`);
          return a.hours.reduce((t, h) => t + h.ok, 0) === N + 2 && `${N + 2} answered`;
        },
        dashboard: () => d.activity?.hours.reduce((t, h) => t + h.ok, 0) === N + 2 && `Activity: ${N + 2} requests`,
      },
    );

    /* ---------- 13. stop ---------- */
    const newPid = (await status()).state.pid;
    await step("stop", 30, async () => void process.kill(newPid, "SIGTERM"), {
      cli: async () => (await status()).state.link.phase === "stopped" && "stopped",
      gateway: async () => !(await live()).nodes[0]!.connected && "offline, not routed",
      dashboard: () => d.node(signer)?.phase === "offline" && "Nodes: offline",
    });

    const md = [
      `${notes[0]}, ${new Date().toISOString()}, gateway ${GW}, devnet. Provider ${me}. The provider pages re-read their heavier data ${d.reads} times in the whole run.`,
      "",
      "| Step | CLI | Gateway | Dashboard | Seconds until all three agreed |",
      "|---|---|---|---|---|",
      ...rows.map((r) => `| ${r.step} | ${r.cli} | ${r.gateway} | ${r.dashboard} | ${r.secs.cli.toFixed(1)} / ${r.secs.gateway.toFixed(1)} / ${r.secs.dashboard.toFixed(1)} |`),
      "",
      ...notes.slice(1).map((n) => `- ${n}`),
      "",
    ].join("\n");
    if (REPORT) writeFileSync(REPORT, md);
    console.log(`\n${md}`);
  } catch (e) {
    console.error(`--- node\n${nodeLog.slice(-3500)}`);
    if (existsSync(nodeDir)) console.error(`--- ${nodeDir}: ${readdirSync(nodeDir).join(", ")}`);
    console.error(`--- steps so far\n${rows.map((r) => `${r.step}: ${r.cli} | ${r.gateway} | ${r.dashboard}`).join("\n")}\n${notes.join("\n")}`);
    throw e;
  } finally {
    // No buyer is ever routed to the stub after the run: close its offer (the wallet signs) and stop the node.
    if (registered) {
      // Once the node holds the wallet key (login --keypair) it sends the close itself; before that the wallet signs.
      const r = await cli("offer", "--close", "--json").catch(() => null);
      const unsigned = r?.code === 0 && (JSON.parse(r.out) as { steps: { unsigned?: string }[] }).steps.some((x) => x.unsigned);
      if (r?.code === 0 && !unsigned) console.log(`offer closed by the node: ${r.out.trim().slice(0, 300)}`);
      else if (unsigned) await sign(r!.out).then((x) => console.log(`offer closed: ${x.join(", ")}`), (e) => console.error(`closing the offer: ${String(e)}`));
      else console.error(`closing the offer: ${r?.out ?? ""}${r?.err ?? ""}`);
    }
    dashboards.forEach((x) => x.close());
    await cli("stop").catch(() => undefined);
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
