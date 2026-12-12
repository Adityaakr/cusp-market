/**
 * How many of the payment channels live on mainnet each admission mode would take (the K1 cost question in
 * docs/spot-payment-channels.md, "What mainnet channels look like").
 *
 *   tsx src/spot/admission-snapshot.ts --snapshot gpa.json --out result.json [--rpc URL] [--cache preimages.json]
 *
 * `--snapshot` is the saved read-only `getProgramAccounts` response for the Foundation program. A channel account
 * stores only the hash of its splits, so for every distinct non-empty hash the script reads the preimage back from
 * the channel's `open` instruction: `getSignaturesForAddress` (oldest signature) and `getTransaction`, both read-only
 * calls to `--rpc` (default the public mainnet endpoint). Nothing is signed or sent. Preimages are cached.
 *
 * None of these channels names CUSP, so taken literally every mode admits zero of them (`wrong_payee`). The question
 * K1 needs answered is about shape: had the same client opened its channel against a CUSP challenge, with CUSP in the
 * seats the server occupies (the payee seat, and the merchant's payout share), would the channel pass? So each channel
 * is evaluated with its payee replaced by CUSP's acceptable payee and its largest-share recipient replaced by CUSP's
 * payout. Every other split recipient is treated as allow-listed (a facilitator's fee account), which is the most
 * generous reading of the allow-list; the payout floor still applies. Mint, grace, status and the splits structure
 * are the channel's own.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";

import { Connection, MAINNET_USDC_MINT, PublicKey } from "@cusp/sdk";
import { decodePcChannel, PAYMENT_CHANNELS_PROGRAM_ID, PcChannelStatus, splitsHash, type PcChannel, type SplitEntry } from "@cusp/sdk/payment-channels";

import { decodeBase58 } from "../shared/base58";
import { flags, jsonSafe, need, sleep } from "../shared/http";
import { admissionConfigFromEnv, admitChannel, DAY_SECS, withAdmissionConfig, type AdmissionPolicy, type RefusalReason } from "./admission";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** Parse the splits preimage out of an `open` instruction's data (after the discriminator). */
export function splitsFromOpenData(data: Uint8Array): SplitEntry[] {
  // disc(1) salt(8) deposit(8) grace(4) open_slot(8) count(4) entries(34 each)
  const at = 1 + 8 + 8 + 4 + 8;
  if (data[0] !== 1 || data.length < at + 4) throw new Error("not an open instruction");
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = v.getUint32(at, true);
  if (data.length !== at + 4 + count * 34) throw new Error(`open data is ${data.length} bytes, expected ${at + 4 + count * 34}`);
  const out: SplitEntry[] = [];
  for (let i = 0; i < count; i++) {
    const o = at + 4 + i * 34;
    out.push({ recipient: new PublicKey(data.slice(o, o + 32)), bps: v.getUint16(o + 32, true) });
  }
  return out;
}

async function fetchPreimage(connection: Connection, channel: PublicKey): Promise<SplitEntry[] | null> {
  let before: string | undefined;
  let oldest: string | null = null;
  for (;;) {
    const sigs = await connection.getSignaturesForAddress(channel, { before, limit: 1000 });
    if (sigs.length === 0) break;
    oldest = sigs[sigs.length - 1].signature;
    if (sigs.length < 1000) break;
    before = oldest;
  }
  if (!oldest) return null;
  // jsonParsed through raw JSON-RPC: it decodes every message version (some opens are version-1 transactions, which
  // web3.js 1.x cannot read) and names each instruction's program, leaving unknown programs' data as base58.
  const res = await fetch(connection.rpcEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: [oldest, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" }] }),
  });
  const body = (await res.json()) as { result?: { transaction: { message: { instructions: { programId: string; data?: string }[] } } }; error?: { message: string } };
  if (body.error) throw new Error(body.error.message);
  for (const ix of body.result?.transaction.message.instructions ?? []) {
    if (ix.programId !== PAYMENT_CHANNELS_PROGRAM_ID.toBase58() || !ix.data) continue;
    const data = decodeBase58(ix.data);
    if (data[0] !== 1) continue;
    return splitsFromOpenData(data);
  }
  return null;
}

export type Shape = "no_splits" | "single_payout_split" | "payee_remainder_plus_fees" | "other";

export interface Evaluation {
  pubkey: string;
  status: string;
  grace: number;
  usdc: boolean;
  shape: Shape | "unknown_preimage";
  splits: { recipient: string; bps: number }[] | null;
  strict: { ok: boolean; reasons: RefusalReason[] };
  standard: { ok: boolean; reasons: RefusalReason[] };
}

/** Put CUSP in the server's seats: the payee seat, and the largest share (the merchant's payout). */
export function substitute(ch: PcChannel, splits: SplitEntry[], cusp: { payee: PublicKey; payout: PublicKey }): { ch: PcChannel; splits: SplitEntry[]; allowed: PublicKey[] } {
  const remainder = 10_000 - splits.reduce((n, e) => n + e.bps, 0);
  let top = -1;
  let topBps = remainder; // the payee's implicit remainder competes for "merchant"
  splits.forEach((e, i) => {
    if (e.bps > topBps) {
      top = i;
      topBps = e.bps;
    }
  });
  const payee = top === -1 ? cusp.payout : cusp.payee; // remainder is the merchant's: the payee is CUSP's payout
  const outSplits = splits.map((e, i) => (i === top ? { recipient: cusp.payout, bps: e.bps } : e));
  const allowed = splits.filter((_, i) => i !== top).map((e) => e.recipient);
  return { ch: { ...ch, payee, distributionHash: splitsHash(outSplits) }, splits: outSplits, allowed };
}

export function classify(splits: SplitEntry[]): Shape {
  if (splits.length === 0) return "no_splits";
  const total = splits.reduce((n, e) => n + e.bps, 0);
  if (splits.length === 1 && total === 10_000) return "single_payout_split";
  if (total < 10_000 && 10_000 - total >= Math.max(...splits.map((e) => e.bps))) return "payee_remainder_plus_fees";
  return "other";
}

export function evaluate(pubkey: string, ch: PcChannel, owner: PublicKey, splits: SplitEntry[] | null, env: Record<string, string | undefined>): Evaluation {
  // Stand-ins for CUSP's keys: any key no mainnet channel uses.
  const cusp = { payee: new PublicKey(Buffer.alloc(32, 0xc1)), payout: new PublicKey(Buffer.alloc(32, 0xc2)) };
  const base: AdmissionPolicy = { acceptablePayees: () => [cusp.payee, cusp.payout], mint: MAINNET_USDC_MINT, minGraceSecs: DAY_SECS };
  const strict = withAdmissionConfig(base, admissionConfigFromEnv({ ...env, CUSP_SPOT_ADMISSION: "strict" }));
  const row = {
    pubkey,
    status: PcChannelStatus[ch.status] ?? String(ch.status),
    grace: ch.gracePeriod,
    usdc: ch.mint.equals(MAINNET_USDC_MINT),
    splits: splits?.map((e) => ({ recipient: e.recipient.toBase58(), bps: e.bps })) ?? null,
  };
  if (!splits) {
    // Unknown preimage: strict needs none to refuse; standard refuses it as unverifiable.
    const s = admitChannel({ ...ch, payee: cusp.payout }, owner, strict);
    return { ...row, shape: "unknown_preimage", strict: { ok: s.ok, reasons: s.reasons }, standard: { ok: false, reasons: ["splits_unverified"] } };
  }
  const sub = substitute(ch, splits, cusp);
  const standard = withAdmissionConfig(base, admissionConfigFromEnv({ ...env, CUSP_SPOT_ADMISSION: "standard", CUSP_SPOT_ALLOWED_SPLITS: sub.allowed.map((k) => k.toBase58()).join(",") }), () => [cusp.payout]);
  const s = admitChannel(sub.ch, owner, strict, sub.splits);
  const t = admitChannel(sub.ch, owner, standard, sub.splits);
  return { ...row, shape: classify(splits), strict: { ok: s.ok, reasons: s.reasons }, standard: { ok: t.ok, reasons: t.reasons } };
}

async function main(): Promise<void> {
  const f = flags();
  const snap = JSON.parse(readFileSync(need(f, "snapshot"), "utf8")) as {
    result: { context: { slot: number }; value: { pubkey: string; account: { data: [string, string]; owner: string } }[] };
  };
  const out = need(f, "out");
  const cachePath = f.cache;
  const cache: Record<string, { recipient: string; bps: number }[] | null> = cachePath && existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, "utf8")) : {};
  const connection = new Connection(f.rpc ?? "https://api.mainnet-beta.solana.com", "confirmed");

  const accounts = snap.result.value.map((a) => ({ pubkey: a.pubkey, owner: new PublicKey(a.account.owner), ch: decodePcChannel(Buffer.from(a.account.data[0], "base64")) }));
  const empty = hex(splitsHash([]));
  const byHash = new Map<string, string>();
  for (const a of accounts) {
    const h = hex(a.ch.distributionHash);
    if (h !== empty && !byHash.has(h)) byHash.set(h, a.pubkey);
  }
  let fetched = 0;
  for (const [h, pubkey] of byHash) {
    if (h in cache) continue;
    // Try every channel with this hash until one still has its open transaction in history.
    let pre: SplitEntry[] | null = null;
    for (const a of accounts.filter((x) => hex(x.ch.distributionHash) === h)) {
      try {
        pre = await fetchPreimage(connection, new PublicKey(a.pubkey));
      } catch (e) {
        console.error(`preimage for ${a.pubkey}: ${(e as Error).message}`);
        await sleep(2_000);
      }
      fetched++;
      await sleep(350);
      if (pre && hex(splitsHash(pre)) === h) break;
      pre = null;
    }
    cache[h] = pre?.map((e) => ({ recipient: e.recipient.toBase58(), bps: e.bps })) ?? null;
    console.log(`${pubkey}: ${cache[h] ? `${cache[h]!.length} split(s)` : "preimage not found"}`);
    if (cachePath) writeFileSync(cachePath, JSON.stringify(cache, null, 2));
  }

  const env = process.env;
  const rows = accounts.map((a) => {
    const h = hex(a.ch.distributionHash);
    const pre = h === empty ? [] : cache[h]?.map((e) => ({ recipient: new PublicKey(e.recipient), bps: e.bps })) ?? null;
    return evaluate(a.pubkey, a.ch, a.owner, pre, env);
  });
  const count = (pred: (r: Evaluation) => boolean, set = rows) => set.filter(pred).length;
  const open = rows.filter((r) => r.status === "Open");
  const tally = (set: Evaluation[]) => ({
    channels: set.length,
    strict: count((r) => r.strict.ok, set),
    standard: count((r) => r.standard.ok, set),
    refusalsStandard: Object.fromEntries(
      [...new Set(set.flatMap((r) => r.standard.reasons))].map((k) => [k, count((r) => r.standard.reasons.includes(k), set)]),
    ),
    shapes: Object.fromEntries([...new Set(set.map((r) => r.shape))].map((k) => [k, count((r) => r.shape === k, set)])),
  });
  const cfg = admissionConfigFromEnv({ ...env, CUSP_SPOT_ADMISSION: "standard" });
  const summary = {
    snapshot: { slot: snap.result.context.slot, program: PAYMENT_CHANNELS_PROGRAM_ID.toBase58() },
    preimages: { distinctNonEmptyHashes: byHash.size, recovered: [...byHash.keys()].filter((h) => cache[h]).length, transactionsRead: fetched },
    standardConfig: { settleCeilingSecs: cfg.settleCeilingSecs, graceMarginSecs: cfg.graceMarginSecs, minGraceSecs: cfg.settleCeilingSecs + cfg.graceMarginSecs, minPayoutShareBps: cfg.minPayoutShareBps },
    literal: "every mode admits 0: none of these channels names CUSP as payee (wrong_payee)",
    all: tally(rows),
    open: tally(open),
    rows,
  };
  writeFileSync(out, JSON.stringify(summary, jsonSafe, 2));
  console.log(JSON.stringify({ all: { ...summary.all }, open: { ...summary.open } }, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
