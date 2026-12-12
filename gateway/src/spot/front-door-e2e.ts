/**
 * End-to-end proof of the spot lane's 402 front door on a local validator running the mainnet payment-channels
 * binary, run by scripts/sf-front-door.sh. A client with no CUSP account gets inference after paying:
 *   - `pay curl` (solana-foundation/pay, the reference CLI) over x402 `upto` and over MPP `session`;
 *   - the x402 TypeScript reference client (@x402/fetch + @x402/svm `UptoSvmScheme`);
 *   - CUSP's own credential builders, which also produce the hostile cases: an overpaying authorization, forged
 *     credentials (tampered transaction, self-paying splits, a challenge CUSP never issued, a stolen bearer proof),
 *     and replays (the same x402 header, the same MPP open), each refused with no money moved.
 * Every success is checked to the micro-dollar on chain: what the payee or payTo received equals what the front door
 * metered, and the client's deposit less that comes back.
 *
 *   tsx src/spot/front-door-e2e.ts --rpc URL --run-dir DIR [--pay BIN] [--x402-clients DIR] [--port 18480]
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";

import { Connection, Keypair, MAINNET_USDC_MINT, PublicKey } from "@cusp/sdk";
import { airdrop, loadKeypair, mintLocalUsdc, signingKeyOf } from "@cusp/sdk/node";
import {
  decodePcChannel,
  getAssociatedTokenAddressSync,
  openIx,
  PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER,
  PcChannelStatus,
  TransactionMessage,
  VersionedTransaction,
  type SplitEntry,
} from "@cusp/sdk/payment-channels";
import { sign } from "@cusp/sdk";

import { encodeBase58 } from "../shared/base58";
import { flags, jsonSafe, need, serve, type Reply } from "../shared/http";
import { stubComplete, stubWeightsHash } from "../shared/stub-llm";
import { admissionConfigFromEnv } from "./admission";
import { FrontDoor, type FrontDoorConfig, type UpstreamResult } from "./front-door";
import { SOLANA_DEVNET_CAIP2 } from "./x402-upto";
import { b64url, fromB64url, jcs } from "./wire";

const USDC = 1_000_000n;
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

interface Check {
  scenario: string;
  name: string;
  ok: boolean;
  detail?: unknown;
}
const checks: Check[] = [];
function expect(scenario: string, name: string, ok: boolean, detail?: unknown): void {
  checks.push({ scenario, name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  [${scenario}] ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail, jsonSafe)}`}`);
}

const weights = stubWeightsHash("cusp-front-door-e2e");
async function upstream(raw: string): Promise<UpstreamResult> {
  const r = JSON.parse(raw);
  const out = stubComplete(weights, r);
  return {
    status: 200,
    json: {
      id: `chatcmpl-${Date.now()}`,
      object: "chat.completion",
      model: r.model ?? "stub",
      choices: [{ index: 0, message: { role: "assistant", content: out.content }, finish_reason: "length" }],
      usage: { prompt_tokens: out.promptTokens, completion_tokens: out.completionTokens, total_tokens: out.promptTokens + out.completionTokens },
    },
  };
}

const body = (content: string, maxTokens = 24) => JSON.stringify({ model: "stub", messages: [{ role: "user", content }], max_tokens: maxTokens });

async function post(url: string, raw: string, headers: Record<string, string> = {}) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: raw });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, text };
}

function parseWwwAuthenticate(h: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  for (const m of h.matchAll(/([a-zA-Z_]+)="([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

async function main(): Promise<void> {
  const f = flags();
  const runDir = need(f, "run-dir");
  const rpc = need(f, "rpc");
  const port = Number(f.port ?? 18480);
  const connection = new Connection(rpc, "confirmed");

  // ---- actors
  const mintAuthority = loadKeypair(join(runDir, "keys", "usdc-mint-authority.json"));
  const payee = Keypair.generate(); // K1 payee: fee payer, rent payer, MPP payee, x402 zero-share seat
  const operator = Keypair.generate(); // voucher signer
  const payout = Keypair.generate(); // x402 payTo
  const clients = { payX402: Keypair.generate(), payMpp: Keypair.generate(), payMppStrict: Keypair.generate(), tsX402: Keypair.generate(), own: Keypair.generate(), mallory: Keypair.generate() };
  await airdrop(connection, payee.publicKey, 20);
  await airdrop(connection, mintAuthority.publicKey, 5);
  for (const k of Object.values(clients)) {
    await airdrop(connection, k.publicKey, 1);
    await mintLocalUsdc(connection, mintAuthority, MAINNET_USDC_MINT, k.publicKey, 5n * USDC);
  }
  for (const owner of [payee.publicKey, payout.publicKey, PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER]) await mintLocalUsdc(connection, mintAuthority, MAINNET_USDC_MINT, owner, 0n);
  const balance = async (owner: PublicKey): Promise<bigint> => {
    const b = await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(MAINNET_USDC_MINT, owner, true)).catch(() => null);
    return b ? BigInt(b.value.amount) : 0n;
  };
  const snapshot = async () => {
    const out: Record<string, bigint> = { payee: await balance(payee.publicKey), payout: await balance(payout.publicKey) };
    for (const [k, v] of Object.entries(clients)) out[k] = await balance(v.publicKey);
    return out;
  };

  // ---- two front doors: standard (x402 + MPP) and strict (MPP only)
  const pricePerToken = 50n; // 0.00005 USDC per token
  const doorConfig = (mode: "standard" | "strict"): FrontDoorConfig => ({
    connection,
    payee,
    operator,
    payout: payout.publicKey,
    mint: MAINNET_USDC_MINT,
    admission: admissionConfigFromEnv({ CUSP_SPOT_ADMISSION: mode, CUSP_SPOT_SETTLE_CEILING_SECS: "600", CUSP_SPOT_GRACE_MARGIN_SECS: "120" }),
    // Reference clients only know mainnet/devnet/testnet CAIP-2 ids: the x402 offer names devnet while every RPC
    // (client and server) points at this local validator. See docs/solana-ai.md.
    x402Network: SOLANA_DEVNET_CAIP2,
    mppNetwork: "localnet",
    pricePerToken,
    suggestedDeposit: 1n * USDC,
    minimumDeposit: 100_000n,
    challengeSecret: Keypair.generate().secretKey.slice(0, 32),
    realm: `cusp-spot-${mode}`,
    upstream,
    settler: { settleAtUnsettled: 1n * USDC, maxUnsettledAgeMs: 300_000, tickMs: 2_000, treasuryOwner: PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER },
  });
  const doors = { standard: new FrontDoor(doorConfig("standard")), strict: new FrontDoor(doorConfig("strict")) };
  const servers = [];
  for (const [i, [name, door]] of Object.entries(doors).entries()) {
    servers.push(
      await serve(
        port + i,
        "127.0.0.1",
        {
          "POST /v1/chat/completions": (req, raw, url) => door.handle(req.headers, raw, url.toString()) as Promise<Reply>,
          "GET /front-door/events": async () => ({ json: { events: door.events, settler: door.settler.events, sessions: door.sessionsView() } }),
        },
        `front-door-${name}`,
      ),
    );
  }
  const url = { standard: `http://127.0.0.1:${port}/v1/chat/completions`, strict: `http://127.0.0.1:${port + 1}/v1/chat/completions` };

  // ---- 1. the challenge
  {
    const S = "1 challenge";
    const r = await post(url.standard, body("hello"));
    const www = parseWwwAuthenticate(r.headers.get("www-authenticate"));
    const pr = r.headers.get("payment-required");
    const req = pr ? JSON.parse(Buffer.from(pr, "base64").toString()) : null;
    expect(S, "no key and no channel: 402 with an MPP session challenge and an x402 upto challenge", r.status === 402 && www.intent === "session" && www.method === "solana" && req?.accepts?.[0]?.scheme === "upto", {
      status: r.status,
      www: { ...www, request: undefined },
      accepts: req?.accepts,
    });
    const sreq = JSON.parse(fromB64url(www.request).toString());
    expect(S, "the MPP request names the Foundation program, operator voucher signing, CUSP as payee and a 900 s grace", sreq.methodDetails.channelProgram === "CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX" && sreq.methodDetails.voucherSigner === "operator" && sreq.recipient === payee.publicKey.toBase58() && sreq.methodDetails.gracePeriodSeconds === 900, sreq);
    const s = await post(url.strict, body("hello"));
    const sw = parseWwwAuthenticate(s.headers.get("www-authenticate"));
    const ss = JSON.parse(fromB64url(sw.request).toString());
    expect(S, "strict mode offers only MPP, with a 24 h grace and no splits (an x402 upto channel always has splits)", s.status === 402 && !s.headers.get("payment-required") && ss.methodDetails.gracePeriodSeconds === 86_400 && !ss.methodDetails.distributionSplits, ss.methodDetails);
  }

  // ---- 2-4. reference clients
  const payBin = f.pay;
  const run = (cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; cwd?: string; timeoutMs?: number } = {}) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      // Asynchronous on purpose: the front door is served from this process's event loop.
      const child = spawn(cmd, args, { env: opts.env, cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      const timer = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs ?? 120_000);
      child.on("close", (status) => {
        clearTimeout(timer);
        resolve({ status, stdout, stderr });
      });
    });
  const runPay = async (scenario: string, who: Keypair, protocol: "--x402" | "--mpp", target: string, content: string) => {
    const home = join(runDir, `pay-home-${scenario.replace(/\W+/g, "-")}`);
    mkdirSync(join(home, ".config", "pay"), { recursive: true });
    const acct = `        keystore: ephemeral\n        auth_required: false\n        active: true\n        pubkey: ${who.publicKey.toBase58()}\n        secret_key_b58: ${encodeBase58(who.secretKey)}\n`;
    writeFileSync(join(home, ".config", "pay", "accounts.yml"), `version: 2\naccounts:\n  devnet:\n    e2e:\n${acct}  localnet:\n    e2e:\n${acct}`, { mode: 0o600 });
    const args = [protocol, "--yolo-upto", "5", "curl", "-s", "-i", "-X", "POST", "-H", "content-type: application/json", "-d", body(content), target];
    const r = await run(payBin!, args, { env: { PATH: process.env.PATH, HOME: home, PAY_RPC_URL: rpc, NO_DNA: "1", NO_COLOR: "1" } });
    writeFileSync(join(runDir, `pay-${scenario.replace(/\W+/g, "-")}.log`), `$ pay ${args.join(" ")}\n--- exit ${r.status}\n--- stdout\n${r.stdout}\n--- stderr\n${r.stderr}\n`);
    return r;
  };
  const statusOf = (raw: string) => [...raw.matchAll(/^HTTP\/[\d.]+ (\d{3})/gm)].map((m) => Number(m[1])).pop() ?? 0;
  const headerOf = (raw: string, name: string) => raw.match(new RegExp(`^${name}:\\s*(.+?)\\r?$`, "gim"))?.pop()?.replace(new RegExp(`^${name}:\\s*`, "i"), "").trim();

  async function settledX402(S: string, who: Keypair, before: Record<string, bigint>, charged: bigint, ceiling: bigint, key: keyof typeof clients) {
    const after = await snapshot();
    const paid = before[key] - after[key];
    const got = after.payout - before.payout;
    expect(S, "payTo received exactly what was metered; the client paid exactly that; the payee seat got nothing", charged > 0n && charged <= ceiling && got === charged && paid === charged && after.payee === before.payee, { charged: charged.toString(), ceiling: ceiling.toString(), payoutGot: got, clientPaid: paid });
  }

  if (payBin) {
    // 2. pay curl, x402 upto
    {
      const S = "2 pay curl x402";
      const before = await snapshot();
      const r = await runPay(S, clients.payX402, "--x402", url.standard, "write a haiku about escrow");
      const status = statusOf(r.stdout);
      const charged = BigInt(headerOf(r.stdout, "x-cusp-charged") ?? "0");
      const pr = headerOf(r.stdout, "payment-response");
      const settle = pr ? JSON.parse(Buffer.from(pr, "base64").toString()) : null;
      expect(S, "pay curl --x402 gets the completion (200) with a PAYMENT-RESPONSE naming the distribute transaction", status === 200 && r.stdout.includes("chat.completion") && settle?.success === true && typeof settle.transaction === "string", { status, settle, stderr: r.stderr.slice(-400) });
      await settledX402(S, clients.payX402, before, charged, doors.standard.ceiling(body("write a haiku about escrow"))!, "payX402");
      const channel = headerOf(r.stdout, "x-cusp-channel");
      const st = channel ? await connection.getAccountInfo(new PublicKey(channel)) : null;
      expect(S, "the request's channel is closed before the response (DISTRIBUTED)", !!st && decodePcChannel(st.data).status === PcChannelStatus.Distributed);
    }
    // 3. pay curl, MPP session (standard and strict)
    for (const [mode, who, key] of [["standard", clients.payMpp, "payMpp"], ["strict", clients.payMppStrict, "payMppStrict"]] as const) {
      const S = `3 pay curl mpp (${mode})`;
      const before = await snapshot();
      const r = await runPay(S, who, "--mpp", url[mode], "explain payment channels in one line");
      const status = statusOf(r.stdout);
      const charged = BigInt(headerOf(r.stdout, "x-cusp-charged") ?? "0");
      const receipt = headerOf(r.stdout, "payment-receipt");
      const rc = receipt ? JSON.parse(fromB64url(receipt).toString()) : null;
      expect(S, "pay curl --mpp opens a session and gets the completion (200) with a Payment-Receipt", status === 200 && r.stdout.includes("chat.completion") && rc?.status === "success" && rc?.intent === "session", { status, rc, stderr: r.stderr.slice(-400) });
      const ch = rc?.reference ? await connection.getAccountInfo(new PublicKey(rc.reference)) : null;
      const st = ch ? decodePcChannel(ch.data) : null;
      expect(S, `the channel is open on chain: payee = CUSP, grace ${mode === "strict" ? "86400" : "900"} s, operator signer`, !!st && st.payee.equals(payee.publicKey) && st.authorizedSigner.equals(operator.publicKey) && st.gracePeriod === (mode === "strict" ? 86_400 : 900), st && { deposit: st.deposit, grace: st.gracePeriod });
      await doors[mode].closeAll();
      const after = await snapshot();
      const paid = before[key] - after[key];
      const got = after.payee - before.payee;
      expect(S, "a cooperative close pays the payee exactly what was metered and refunds the rest of the deposit", charged > 0n && got === charged && paid === charged, { charged: charged.toString(), payeeGot: got, clientPaid: paid, deposit: st?.deposit });
    }
  } else {
    expect("2-3 pay curl", "pay binary supplied (--pay)", false, "skipped: no --pay");
  }

  // 4. the x402 TypeScript reference client
  if (f["x402-clients"]) {
    const S = "4 @x402/fetch + UptoSvmScheme";
    const dir = f["x402-clients"];
    const key = join(runDir, "keys", "ts-x402-client.json");
    writeFileSync(key, JSON.stringify(Array.from(clients.tsX402.secretKey)), { mode: 0o600 });
    copyFileSync(new URL("./e2e/x402-ts-client.mjs", import.meta.url), join(dir, "x402-ts-client.mjs"));
    const before = await snapshot();
    const raw = body("name three stablecoins");
    let out: { status: number; body: string; paymentResponse: unknown; charged: string | null } | null = null;
    const r = await run("node", [join(dir, "x402-ts-client.mjs"), url.standard, key, rpc, raw], { cwd: dir, env: process.env });
    try {
      out = JSON.parse(r.stdout);
    } catch {
      console.error(`x402 TS client exited ${r.status}: ${r.stderr.slice(-2000)}`);
    }
    writeFileSync(join(runDir, "x402-ts-client.json"), JSON.stringify(out, null, 2));
    expect(S, "the TS reference client pays the upto challenge and gets the completion (200)", out?.status === 200 && out.body.includes("chat.completion") && (out.paymentResponse as { success?: boolean })?.success === true, out && { status: out.status, paymentResponse: out.paymentResponse });
    await settledX402(S, clients.tsX402, before, BigInt(out?.charged ?? "0"), doors.standard.ceiling(raw)!, "tsX402");
  } else {
    expect("4 TS x402 client", "x402 client dir supplied (--x402-clients)", false, "skipped: no --x402-clients");
  }

  // ---- 5. CUSP's own credential builders, and the hostile cases
  const challengeFor = async (target: string, raw: string) => {
    const r = await post(target, raw);
    const pr = r.headers.get("payment-required");
    return { x402: pr ? JSON.parse(Buffer.from(pr, "base64").toString()).accepts[0] : null, mpp: parseWwwAuthenticate(r.headers.get("www-authenticate")) };
  };
  const openTx = (o: { payer: Keypair; payee: PublicKey; signer: PublicKey; salt: bigint; openSlot: bigint; deposit: bigint; grace: number; splits: SplitEntry[]; blockhash: string; feePayer: PublicKey }) => {
    const { ix, channel } = openIx({ payer: o.payer.publicKey, rentPayer: o.feePayer, payee: o.payee, mint: MAINNET_USDC_MINT, authorizedSigner: o.signer, salt: o.salt, openSlot: o.openSlot, deposit: o.deposit, gracePeriod: o.grace, splits: o.splits });
    const memo = { programId: MEMO, keys: [], data: Buffer.from(Keypair.generate().publicKey.toBase58().slice(0, 32)) };
    const msg = new TransactionMessage({ payerKey: o.feePayer, recentBlockhash: o.blockhash, instructions: [ix, memo] }).compileToV0Message();
    const tx = new VersionedTransaction(msg);
    tx.sign([o.payer]);
    return { channel, tx };
  };
  let saltN = 7_000n;
  const uptoHeader = (who: Keypair, acc: Record<string, any>, o: { amount?: bigint; splits?: SplitEntry[]; tamper?: (tx: VersionedTransaction) => void } = {}) => {
    const amount = o.amount ?? BigInt(acc.amount);
    const salt = saltN++;
    const openSlot = BigInt(acc.extra.recentSlot);
    const feePayer = new PublicKey(acc.extra.feePayer);
    const signer = new PublicKey(acc.extra.receiverAuthorizer);
    const { channel, tx } = openTx({ payer: who, payee: feePayer, signer, salt, openSlot, deposit: amount, grace: acc.extra.withdrawDelay, splits: o.splits ?? [{ recipient: new PublicKey(acc.payTo), bps: 10_000 }], blockhash: acc.extra.recentBlockhash, feePayer });
    o.tamper?.(tx);
    const now = Math.floor(Date.now() / 1000);
    const payload = { from: who.publicKey.toBase58(), maxAmount: amount.toString(), expiresAt: now + acc.maxTimeoutSeconds, validAfter: now, nonce: salt.toString(), openSlot: openSlot.toString(), channelId: channel.toBase58(), deposit: amount.toString(), authorizedSigner: signer.toBase58(), openTransaction: Buffer.from(tx.serialize()).toString("base64") };
    return { channel, header: Buffer.from(JSON.stringify({ x402Version: 2, accepted: { ...acc, amount: amount.toString() }, payload })).toString("base64") };
  };
  const refusedNoMoney = async (S: string, name: string, r: Awaited<ReturnType<typeof post>>, before: Record<string, bigint>, channel?: PublicKey, code?: string) => {
    const after = await snapshot();
    const moved = Object.keys(before).filter((k) => before[k] !== after[k]);
    const exists = channel ? !!(await connection.getAccountInfo(channel)) : false;
    const why = JSON.stringify(r.json ?? {});
    expect(S, name, r.status === 402 && moved.length === 0 && !exists && (!code || why.includes(code)), { status: r.status, moved, channelCreated: exists, why: why.slice(0, 300) });
  };

  // 5a. CUSP's own x402 client, then a replay of the same header
  {
    const S = "5a x402 own client + replay";
    const raw = body("what is a voucher", 16);
    const { x402: acc } = await challengeFor(url.standard, raw);
    const { channel, header } = uptoHeader(clients.own, acc);
    const before = await snapshot();
    const ok = await post(url.standard, raw, { "payment-signature": header });
    const charged = BigInt(ok.headers.get("x-cusp-charged") ?? "0");
    expect(S, "a correctly built upto authorization is served (200)", ok.status === 200, { status: ok.status, why: ok.json });
    await settledX402(S, clients.own, before, charged, BigInt(acc.amount), "own");
    const before2 = await snapshot();
    const replay = await post(url.standard, raw, { "payment-signature": header });
    const after = await snapshot();
    expect(S, "the same PAYMENT-SIGNATURE replayed is refused (channel already open) and moves no money", replay.status === 402 && JSON.stringify(replay.json).includes("invalid_upto_svm_channel_already_open") && Object.keys(before2).every((k) => before2[k] === after[k]), { status: replay.status, channel: channel.toBase58() });
  }

  // 5b. overpaying authorization
  {
    const S = "5b x402 overpay";
    const raw = body("overpay me", 16);
    const { x402: acc } = await challengeFor(url.standard, raw);
    const { channel, header } = uptoHeader(clients.mallory, acc, { amount: BigInt(acc.amount) * 3n });
    const before = await snapshot();
    await refusedNoMoney(S, "an authorization for 3x this request's ceiling is refused before anything is signed", await post(url.standard, raw, { "payment-signature": header }), before, channel, "invalid_upto_svm_amount_mismatch");
  }

  // 5c. forged x402: transaction bytes tampered after the payer signed; splits paying the client
  {
    const S = "5c x402 forged";
    const raw = body("forged", 16);
    const { x402: acc } = await challengeFor(url.standard, raw);
    const t = uptoHeader(clients.mallory, acc, {
      tamper: (tx) => {
        const ix = tx.message.compiledInstructions[0];
        ix.data = Uint8Array.from(ix.data);
        ix.data[9] ^= 0x01; // deposit low byte
      },
    });
    let before = await snapshot();
    await refusedNoMoney(S, "a transaction altered after the payer signed (payer signature no longer valid) is refused", await post(url.standard, raw, { "payment-signature": t.header }), before, t.channel, "bad_payer_signature");
    const s = uptoHeader(clients.mallory, acc, { splits: [{ recipient: clients.mallory.publicKey, bps: 10_000 }] });
    before = await snapshot();
    await refusedNoMoney(S, "a payer-signed open whose splits pay the client back is refused", await post(url.standard, raw, { "payment-signature": s.header }), before, s.channel, "distribution is not 100% to payTo");
    const w = uptoHeader(clients.mallory, { ...acc, extra: { ...acc.extra, withdrawDelay: 1 } });
    before = await snapshot();
    await refusedNoMoney(S, "a 1 s withdraw delay (the 1 s grace loss case) is refused", await post(url.standard, raw, { "payment-signature": w.header }), before, w.channel, "invalid_payment_requirements");
  }

  // 5d. MPP: CUSP's own session client (open, use, use, close), then forgeries and replays
  {
    const S = "5d mpp own client";
    const raw = body("session call", 16);
    const { mpp } = await challengeFor(url.standard, raw);
    const req = JSON.parse(fromB64url(mpp.request).toString());
    const who = clients.own;
    const splits = (req.methodDetails.distributionSplits ?? []).map((s: { recipient: string; shareBps: number }) => ({ recipient: new PublicKey(s.recipient), bps: s.shareBps }));
    const salt = saltN++;
    const deposit = 500_000n;
    const openSlot = BigInt(req.methodDetails.recentSlot);
    const { channel, tx } = openTx({ payer: who, payee: new PublicKey(req.recipient), signer: new PublicKey(req.methodDetails.operator), salt, openSlot, deposit, grace: req.methodDetails.gracePeriodSeconds, splits, blockhash: req.methodDetails.recentBlockhash, feePayer: new PublicKey(req.methodDetails.feePayerKey) });
    const proofOf = (k: Keypair, challengeId: string, ch: PublicKey) => ({
      type: "proof",
      challengeId,
      payer: k.publicKey.toBase58(),
      signature: encodeBase58(sign(signingKeyOf(k), Buffer.from(jcs({ channelId: ch.toBase58(), domain: "mpp-session-auth-v1", payer: k.publicKey.toBase58(), sessionChallengeId: challengeId }), "utf8"))),
    });
    const auth = proofOf(who, mpp.id, channel);
    const challenge = { id: mpp.id, realm: mpp.realm, method: mpp.method, intent: mpp.intent, request: mpp.request, expires: mpp.expires };
    const cred = (payload: Record<string, unknown>, ch = challenge) => `Payment ${b64url(JSON.stringify({ challenge: ch, source: `did:pkh:solana:${who.publicKey.toBase58()}`, payload }))}`;
    const openPayload = { action: "open", channelId: channel.toBase58(), payer: who.publicKey.toBase58(), payee: req.recipient, mint: req.currency, authorizedSigner: req.methodDetails.operator, salt: salt.toString(), depositAmount: deposit.toString(), gracePeriodSeconds: req.methodDetails.gracePeriodSeconds, openSlot: openSlot.toString(), ...(splits.length ? { distributionSplits: req.methodDetails.distributionSplits } : {}), authentication: auth, transaction: Buffer.from(tx.serialize()).toString("base64") };
    const before = await snapshot();
    const o = await post(url.standard, raw, { authorization: cred(openPayload) });
    const c1 = BigInt(o.headers.get("x-cusp-charged") ?? "0");
    expect(S, "open: the channel is opened, admitted and the first call served (200)", o.status === 200 && !!o.headers.get("payment-receipt"), { status: o.status, why: o.json?.error ?? o.json?.detail });
    const u = await post(url.standard, raw, { authorization: cred({ action: "use", channelId: channel.toBase58(), authentication: auth }) });
    const u2 = await post(url.standard, body("another", 8), { authorization: cred({ action: "use", channelId: channel.toBase58(), authentication: auth }) });
    const c2 = BigInt(u.headers.get("x-cusp-charged") ?? "0") + BigInt(u2.headers.get("x-cusp-charged") ?? "0");
    const rc = JSON.parse(fromB64url(u2.headers.get("payment-receipt") ?? b64url("{}")).toString());
    expect(S, "use x2: the reusable bearer proof is served and the receipt's cumulative grows", u.status === 200 && u2.status === 200 && BigInt(rc.spent ?? "0") === c1 + c2, { spent: rc.spent, metered: (c1 + c2).toString() });

    const S2 = "5e mpp forged";
    let b = await snapshot();
    const stolen = await post(url.standard, raw, { authorization: cred({ action: "use", channelId: channel.toBase58(), authentication: proofOf(clients.mallory, mpp.id, channel) }) });
    expect(S2, "a use with a proof signed by someone other than the channel's payer is refused", stolen.status === 402 && JSON.stringify(stolen.json).includes("verification-failed"), stolen.json);
    const forgedSig = await post(url.standard, raw, { authorization: cred({ action: "use", channelId: channel.toBase58(), authentication: { ...auth, signature: encodeBase58(new Uint8Array(64).fill(7)) } }) });
    expect(S2, "a use with a forged proof signature is refused", forgedSig.status === 402 && JSON.stringify(forgedSig.json).includes("verification-failed"), forgedSig.json);
    const altered = { ...challenge, request: b64url(jcs({ ...req, recipient: clients.mallory.publicKey.toBase58() })) };
    const bad = await post(url.standard, raw, { authorization: cred(openPayload, altered) });
    expect(S2, "a credential echoing a challenge CUSP never issued (HMAC mismatch) is refused", bad.status === 402 && JSON.stringify(bad.json).includes("invalid-challenge"), bad.json);
    const after = await snapshot();
    expect(S2, "none of the forgeries moved money", Object.keys(b).every((k) => b[k] === after[k]));

    const S3 = "5f mpp replay";
    b = await snapshot();
    const replay = await post(url.standard, raw, { authorization: cred(openPayload) });
    expect(S3, "the same open credential replayed is refused (channel already open) and moves no money", replay.status === 402 && JSON.stringify(replay.json).includes("already open"), replay.json);
    const after2 = await snapshot();
    expect(S3, "balances unchanged by the replay", Object.keys(b).every((k) => b[k] === after2[k]));

    const close = await post(url.standard, raw, { authorization: cred({ action: "close", channelId: channel.toBase58(), authentication: auth }) });
    const closed = close.json as { settled?: string; refunded?: string } | null;
    const end = await snapshot();
    expect(S, "close: settleAndSeal + distribute; the payee gets every metered micro-dollar, the client the rest", close.status === 200 && end.payee - before.payee === c1 + c2 && before.own - end.own === c1 + c2 && closed?.settled === (c1 + c2).toString(), { closed, payeeGot: end.payee - before.payee, clientPaid: before.own - end.own });
    const afterClose = await post(url.standard, raw, { authorization: cred({ action: "use", channelId: channel.toBase58(), authentication: auth }) });
    expect(S, "after close the bearer proof no longer buys service", afterClose.status === 402, afterClose.json);
  }

  for (const d of Object.values(doors)) await d.closeAll();
  for (const s of servers) s.close();
  const failed = checks.filter((c) => !c.ok);
  const summary = { rpc, passed: checks.length - failed.length, failed: failed.length, checks, events: { standard: doors.standard.events, strict: doors.strict.events }, settler: { standard: doors.standard.settler.events, strict: doors.strict.settler.events } };
  writeFileSync(join(runDir, "front-door-summary.json"), JSON.stringify(summary, jsonSafe, 2));
  console.log(`\n${summary.passed}/${checks.length} checks passed; summary in ${join(runDir, "front-door-summary.json")}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
