/**
 * The account channel routes' transactions (src/account-channels.ts): what the wallet is asked to sign, and the checks
 * that keep a channel out until it has CUSP's leg-1 shape. The live round trip is test/live/channel.devnet.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { Transaction } from "@solana/web3.js";
import { encodeBase58 } from "@cusp/sdk/base58";

import { buildOpen, buildTopUp, ChannelRequestError, readOwnChannel, type ChannelConfig } from "../src/account-channels";
import { leg1Splits } from "../src/payments/admission";
import { channelAddress, CHANNEL_ACCOUNT_LEN, PAYMENT_CHANNELS_PROGRAM, PC_IX, splitsHash } from "../src/payments/channels";
import { pubkeyBytes, type SolanaRpc } from "../src/payments/solana";

const key = (n: number) => encodeBase58(new Uint8Array(32).fill(n));
const BUYER = key(11);
const cfg: ChannelConfig = { payee: key(1), operator: key(2), vault: key(3), mints: [key(4), key(5)], primaryMint: key(4), operatorCapMicro: 5_000_000n, programId: PAYMENT_CHANNELS_PROGRAM };

/** A channel account as the program stores it. */
function channelAccount(o: { payer?: string; payee?: string; signer?: string; mint?: string; deposit?: bigint; grace?: number; status?: number; splits?: { recipient: string; bps: number }[] }) {
  const d = new Uint8Array(CHANNEL_ACCOUNT_LEN);
  const v = new DataView(d.buffer);
  d[0] = 1;
  d[3] = o.status ?? 0;
  v.setBigUint64(4, 7n, true);
  v.setBigUint64(12, o.deposit ?? 2_000_000n, true);
  v.setUint32(52, o.grace ?? 3600, true);
  d.set(splitsHash(o.splits ?? leg1Splits(cfg.vault)), 56);
  d.set(pubkeyBytes(o.payer ?? BUYER), 88);
  d.set(pubkeyBytes(o.payee ?? cfg.payee), 120);
  d.set(pubkeyBytes(o.signer ?? cfg.operator), 152);
  d.set(pubkeyBytes(o.mint ?? cfg.primaryMint), 184);
  d.set(pubkeyBytes(o.payer ?? BUYER), 216);
  v.setBigUint64(248, 900n, true);
  return d;
}

/** The PDA the account above lives at (salt 7, open slot 900). */
function addressOf(o: { payer?: string; payee?: string; signer?: string; mint?: string } = {}) {
  return channelAddress({ payer: o.payer ?? BUYER, payee: o.payee ?? cfg.payee, mint: o.mint ?? cfg.primaryMint, authorizedSigner: o.signer ?? cfg.operator, salt: 7n, openSlot: 900n })[0];
}

const rpcWith = (accounts: Record<string, Uint8Array> = {}) =>
  ({
    getSlot: async () => 1234,
    getLatestBlockhash: async () => ({ blockhash: key(9), lastValidBlockHeight: 99 }),
    getAccountInfo: async (a: string) => (accounts[a] ? { owner: PAYMENT_CHANNELS_PROGRAM, data: accounts[a]!, lamports: 1, executable: false } : null),
  }) as unknown as SolanaRpc;

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof ChannelRequestError ? e.code : String(e);
  }
};

test("open: an unsigned operator-mode open the wallet alone signs, with CUSP's leg-1 shape", async () => {
  const r = await buildOpen(cfg, rpcWith(), BUYER, { depositMicro: "2000000" });
  assert.equal(r.mode, "operator");
  assert.equal(r.signer, cfg.operator);
  assert.deepEqual(r.signers, [BUYER], "the wallet is the fee payer and the only signer");
  const tx = Transaction.from(Buffer.from(r.transaction, "base64"));
  assert.equal(tx.feePayer?.toBase58(), BUYER);
  assert.equal(tx.recentBlockhash, key(9));
  assert.ok(tx.signatures.every((s) => s.signature === null), "nothing is signed");
  const ix = tx.instructions[0]!;
  assert.equal(ix.programId.toBase58(), PAYMENT_CHANNELS_PROGRAM);
  assert.equal(ix.data[0], PC_IX.open);
  assert.equal(ix.data.readBigUInt64LE(9), 2_000_000n, "deposit");
  assert.equal(ix.data.readUInt32LE(17), 3600, "grace");
  assert.equal(ix.data.readBigUInt64LE(21), 1234n, "open slot");
  assert.equal(ix.keys[2]!.pubkey.toBase58(), cfg.payee);
  assert.equal(ix.keys[4]!.pubkey.toBase58(), cfg.operator);
  assert.equal(ix.keys[5]!.pubkey.toBase58(), r.channel);
  const salt = ix.data.readBigUInt64LE(1);
  assert.equal(r.channel, channelAddress({ payer: BUYER, payee: cfg.payee, mint: cfg.primaryMint, authorizedSigner: cfg.operator, salt, openSlot: 1234n })[0]);
});

test("open: session mode with the buyer's key, another accepted mint, and the refusals", async () => {
  const s = await buildOpen(cfg, rpcWith(), BUYER, { depositMicro: "50000000", signer: key(20), mint: key(5) });
  assert.equal(s.mode, "session");
  assert.equal(s.mint, key(5));
  assert.equal(await code(buildOpen(cfg, rpcWith(), BUYER, { depositMicro: "5000001" })), "deposit_over_cap");
  assert.equal(await code(buildOpen(cfg, rpcWith(), BUYER, { depositMicro: "1", mint: key(6) })), "invalid_mint");
  assert.equal(await code(buildOpen(cfg, rpcWith(), BUYER, { depositMicro: "0" })), "invalid_parameter");
  assert.equal(await code(buildOpen(cfg, rpcWith(), BUYER, { depositMicro: 5 })), "invalid_parameter");
  assert.equal(await code(buildOpen(cfg, rpcWith(), BUYER, { depositMicro: "1", signer: "nope" })), "invalid_parameter");
});

test("confirm: a channel with CUSP's shape attaches; another wallet's, a wrong payee, short grace or a missing one does not", async () => {
  const ok = addressOf();
  const r = await readOwnChannel(cfg, rpcWith({ [ok]: channelAccount({}) }), BUYER, ok);
  assert.equal(r.mode, "operator");
  assert.equal(r.info.depositMicro, "2000000");
  assert.equal(r.info.payer, BUYER);
  const session = addressOf({ signer: key(20) });
  assert.equal((await readOwnChannel(cfg, rpcWith({ [session]: channelAccount({ signer: key(20) }) }), BUYER, session)).mode, "session");
  assert.equal(await code(readOwnChannel(cfg, rpcWith(), BUYER, ok)), "channel_not_found");
  assert.equal(await code(readOwnChannel(cfg, rpcWith({ [ok]: channelAccount({}) }), key(12), ok)), "not_your_channel");
  const badPayee = addressOf({ payee: key(13) });
  assert.equal(await code(readOwnChannel(cfg, rpcWith({ [badPayee]: channelAccount({ payee: key(13) }) }), BUYER, badPayee)), "channel_refused");
  assert.equal(await code(readOwnChannel(cfg, rpcWith({ [ok]: channelAccount({ grace: 1 }) }), BUYER, ok)), "channel_refused");
  assert.equal(await code(readOwnChannel(cfg, rpcWith({ [ok]: channelAccount({ splits: [{ recipient: BUYER, bps: 10_000 }] }) }), BUYER, ok)), "channel_refused");
  assert.equal(await code(readOwnChannel(cfg, rpcWith({ [ok]: channelAccount({ deposit: 6_000_000n }) }), BUYER, ok)), "channel_refused", "operator deposit above the cap");
  assert.equal(await code(readOwnChannel(cfg, rpcWith({ [ok]: channelAccount({ status: 2 }) }), BUYER, ok)), "channel_refused", "a closing channel is not admitted");
});

test("top-up: an unsigned top_up for the wallet, within the operator cap", async () => {
  const ok = addressOf();
  const rpc = rpcWith({ [ok]: channelAccount({}) });
  const r = await buildTopUp(cfg, rpc, BUYER, ok, "1000000");
  assert.equal(r.depositMicro, "3000000");
  const ix = Transaction.from(Buffer.from(r.transaction, "base64")).instructions[0]!;
  assert.equal(ix.data[0], PC_IX.topUp);
  assert.equal(await code(buildTopUp(cfg, rpc, BUYER, ok, "3000001")), "deposit_over_cap");
  assert.equal(await code(buildTopUp(cfg, rpc, key(12), ok, "1")), "not_your_channel");
});
