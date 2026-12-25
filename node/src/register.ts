/**
 * `cusp-node register` and `cusp-node offer`: put this provider on the CUSP program v2 on devnet (docs/spec.md
 * section 8). The provider's transactions come from sdk/src/provider-tx.ts, which the dashboard signs too; reads and
 * model entries go through the SDK's program client (sdk/src/program).
 *
 * register sends, in order and only what is missing:
 *   1. `register_model` for a served build the program does not know, only with --register-models (it is shared state:
 *      the entry is built from the pinned Hugging Face manifest and must hash to the catalogue's root). A community
 *      model's entry holds only its name and fingerprint, so it needs no flag and goes with the offer in step 3;
 *   2. `register_provider` with the stake (test USDC on devnet) and `add_receipt_key` for this node's key, which the
 *      authority and the receipt key both sign;
 *   3. `upsert_offer` for every served model: prices, context, max output, quantization tier and capabilities.
 *
 * offer re-sends step 3 (a new offer version) or closes an offer. Without the authority key on this machine, both
 * write the unsigned transactions (base64, already signed by the receipt key where needed) for the wallet to sign.
 * Devnet only: the RPC's genesis hash is checked before anything is sent.
 */
import { Connection, Keypair, PublicKey, sendAndConfirmTransaction, Transaction, TransactionInstruction } from "@solana/web3.js";

import { MAINNET_GENESIS_HASH } from "@cusp/sdk/agent-onchain";
import { CuspProgramClient, DEVNET_GENESIS_HASH, LICENCE, programError, type ProviderView } from "@cusp/sdk/program";
import { ProviderTxBuilder, type OfferSpec, type ProviderTx } from "@cusp/sdk/provider-tx";

import { buildManifest, HubClient } from "../../gateway/src/registry/hub";
import type { NodeConfig, ServedModel } from "./config";
import type { KeyFile } from "./keys";

export interface Prices {
  /** Micro-USDC per 1M tokens. */
  priceIn: bigint;
  priceOut: bigint;
  priceCached: bigint;
}

export function offerSpec(m: ServedModel, p: Prices): OfferSpec {
  return { model: m.id, manifestRoot: m.manifestRoot, ...p, contextLength: m.contextLength, maxOutput: m.maxOutput, quantization: m.quantization, supports: m.supports };
}

const licenceClass = (c: string) => (c === "permissive" ? LICENCE.permissive : c === "copyleft" || c === "custom" ? LICENCE.openRestricted : c === "non-commercial" ? LICENCE.nonCommercial : LICENCE.unknown);

/** Devnet, or (allowLocal) a validator on this machine; mainnet never. */
export async function assertDevnet(conn: Connection, allowLocal = false): Promise<void> {
  const g = await conn.getGenesisHash();
  if (g === DEVNET_GENESIS_HASH) return;
  if (allowLocal && g !== MAINNET_GENESIS_HASH) return;
  throw new Error(`this RPC is not on the network CUSP runs on (genesis ${g}); leave out --rpc to use the right one`);
}

export interface Step {
  what: string;
  signature: string | null;
  /** Base64 transaction for the wallet, when the authority key is not on this machine. */
  unsigned: string | null;
}

interface Ctx {
  conn: Connection;
  client: CuspProgramClient;
  authority: PublicKey;
  authorityKey: Keypair | null;
  receiptKey: Keypair;
}

async function send(c: Ctx, what: string, tx: Transaction, extra: Keypair[] = []): Promise<Step> {
  tx.feePayer = c.authority;
  if (!c.authorityKey) {
    tx.recentBlockhash = (await c.conn.getLatestBlockhash("confirmed")).blockhash;
    if (extra.length) tx.partialSign(...extra);
    return { what, signature: null, unsigned: tx.serialize({ requireAllSignatures: false }).toString("base64") };
  }
  try {
    const signature = await sendAndConfirmTransaction(c.conn, tx, [c.authorityKey, ...extra], { commitment: "confirmed" });
    return { what, signature, unsigned: null };
  } catch (e) {
    const pe = programError((e as { logs?: string[] }).logs);
    throw new Error(`${what}: ${pe ? `${pe.name}: ${pe.message}` : (e as Error).message}`);
  }
}

const transaction = (t: ProviderTx) => new Transaction().add(...t.instructions.map((i) => new TransactionInstruction({ programId: new PublicKey(i.programId), data: Buffer.from(i.data), keys: i.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })) })));

export interface RegisterOptions {
  rpc: string;
  config: NodeConfig;
  receiptKey: KeyFile;
  authorityKey: KeyFile | null;
  name: string;
  /** Micro test USDC; at least the program's minimum stake. */
  stake: bigint | null;
  /** The stake mint when it is not the settlement mint: one the admin allowed (Circle's USDC on devnet). */
  stakeMint?: string | null;
  prices: Map<string, Prices>;
  registerModels?: boolean;
  /** Base manifests per served root (from the catalogue), recorded on a new model entry. */
  bases?: Map<string, string | null>;
  hub?: HubClient;
  programId?: PublicKey;
  allowLocalValidator?: boolean;
  log?: (s: string) => void;
}

export interface RegisterResult {
  provider: string;
  steps: Step[];
  view: ProviderView | null;
}

function ctx(o: Pick<RegisterOptions, "rpc" | "config" | "receiptKey" | "authorityKey" | "programId">): Ctx {
  const conn = new Connection(o.rpc, "confirmed");
  const client = o.programId ? new CuspProgramClient(conn, o.programId) : new CuspProgramClient(conn);
  const authority = new PublicKey(o.config.provider);
  const authorityKey = o.authorityKey ? Keypair.fromSecretKey(o.authorityKey.secretKey) : null;
  if (authorityKey && !authorityKey.publicKey.equals(authority)) throw new Error(`the authority key is ${authorityKey.publicKey.toBase58()}, but the config's provider is ${o.config.provider}`);
  return { conn, client, authority, authorityKey, receiptKey: Keypair.fromSecretKey(o.receiptKey.secretKey) };
}

export async function register(o: RegisterOptions): Promise<RegisterResult> {
  const c = ctx(o);
  await assertDevnet(c.conn, o.allowLocalValidator);
  const log = o.log ?? (() => undefined);
  const steps: Step[] = [];
  const cfg = await c.client.fetchConfig();
  if (cfg.paused) throw new Error("the program is paused");
  const b = builder(c, cfg.usdcMint);

  // 1. Model entries.
  for (const m of o.config.models) {
    if (m.community || (await c.client.fetchModel(m.manifestRoot))) continue;
    if (!o.registerModels) throw new Error(`${m.id} (manifest ${m.manifestRoot.slice(0, 12)}…) is not registered on chain; pass --register-models to register it from its pinned Hugging Face manifest`);
    if (!m.repo || !m.commit) throw new Error(`${m.id}: the config has no pinned repo and commit to build the manifest from`);
    log(`building the manifest of ${m.repo}@${m.commit.slice(0, 8)}${m.file ? ` ${m.file}` : ""} from the Hub …`);
    const man = await buildManifest(o.hub ?? new HubClient(), m.repo, m.commit, { ggufFile: m.file ?? undefined });
    if (man.manifestRoot !== m.manifestRoot) throw new Error(`${m.repo}@${m.commit} hashes to ${man.manifestRoot}, not the catalogue's ${m.manifestRoot}`);
    const ix = await c.client.registerModel(c.authority, { manifestRoot: m.manifestRoot, slug: m.id, hfRepo: m.repo, hfCommit: m.commit, weightsRoot: man.weightsRoot, licenceClass: licenceClass(man.licence.class), quantization: m.quantization, baseManifest: o.bases?.get(m.manifestRoot) ?? null });
    steps.push(await send(c, `register_model ${m.id}`, new Transaction().add(ix)));
  }

  // 2. Provider and receipt key.
  let view = await c.client.fetchProvider(c.authority);
  const keyOwner = await c.client.receiptKeyOwner(c.receiptKey.publicKey);
  if (keyOwner && !keyOwner.equals(c.authority)) throw new Error(`receipt key ${c.receiptKey.publicKey.toBase58()} is registered to another provider (${keyOwner.toBase58()})`);
  if (!view) {
    const stake = o.stake ?? cfg.minStake;
    if (stake < cfg.minStake) throw new Error(`the minimum stake is ${cfg.minStake} micro-USDC`);
    const [tx] = b.plan({ register: { name: o.name, stake, ...(o.stakeMint ? { mint: o.stakeMint } : {}) }, receiptKey: keyOwner ? null : c.receiptKey.publicKey.toBase58() });
    steps.push(await send(c, `register_provider (stake ${stake}) + add_receipt_key`, transaction(tx!), keyOwner ? [] : [c.receiptKey]));
  } else if (!keyOwner) {
    steps.push(await send(c, "add_receipt_key", transaction(b.plan({ receiptKey: c.receiptKey.publicKey.toBase58() })[0]!), [c.receiptKey]));
  }

  // 3. Offers.
  steps.push(...(await upsertOffers(c, o.config.models, o.prices)));
  view = await c.client.fetchProvider(c.authority);
  return { provider: c.authority.toBase58(), steps, view };
}

const builder = (c: Ctx, settlementMint?: PublicKey) => new ProviderTxBuilder(c.authority.toBase58(), c.client.programId.toBase58(), settlementMint?.toBase58());

async function upsertOffers(c: Ctx, models: ServedModel[], prices: Map<string, Prices>): Promise<Step[]> {
  const offers: OfferSpec[] = [];
  for (const m of models) {
    const p = prices.get(m.id);
    if (!p) throw new Error(`no price for ${m.id}: pass --price-in and --price-out (USDC per 1M tokens)`);
    offers.push({ ...offerSpec(m, p), ...(m.community && !(await c.client.fetchModel(m.manifestRoot)) ? { newModel: true } : {}) });
  }
  // A new entry opens a vault in the program's settlement mint.
  const mint = offers.some((x) => x.newModel) ? (await c.client.fetchConfig()).usdcMint : undefined;
  const out: Step[] = [];
  for (const t of builder(c, mint).plan({ offers })) out.push(await send(c, `upsert_offer ${t.models.map((id) => `${id} (${models.find((m) => m.id === id)!.quantization})`).join(", ")}`, transaction(t)));
  return out;
}

export interface OfferOptions extends Omit<RegisterOptions, "name" | "stake" | "registerModels" | "bases" | "hub"> {
  /** Only these models; default all served. */
  only?: string[];
  close?: boolean;
}

export async function offer(o: OfferOptions): Promise<{ steps: Step[]; offers: { model: string; version: number | null; active: boolean | null }[] }> {
  const c = ctx(o);
  await assertDevnet(c.conn, o.allowLocalValidator);
  if (!(await c.client.fetchProvider(c.authority))) throw new Error("this provider is not registered yet: run cusp-node register");
  const models = o.config.models.filter((m) => !o.only?.length || o.only.includes(m.id));
  if (!models.length) throw new Error(`no served model matches ${o.only?.join(", ")}`);
  let steps: Step[];
  if (o.close) {
    steps = [];
    for (const m of models) steps.push(await send(c, `close_offer ${m.id}`, transaction(builder(c).closeOfferTx(m.id, m.manifestRoot))));
  } else steps = await upsertOffers(c, models, o.prices);
  const offers = [];
  for (const m of models) {
    const v = await c.client.fetchOffer(c.authority, m.manifestRoot);
    offers.push({ model: m.id, version: v?.version ?? null, active: v?.active ?? null });
  }
  return { steps, offers };
}

export type StakeAction = "add" | "unstake" | "withdraw";

/**
 * Stake on the program: `add` moves test USDC from the authority's token account into the stake vault; `unstake`
 * starts the unbonding period for `amount`; `withdraw` pays out whatever has finished unbonding.
 */
export async function stake(o: Omit<RegisterOptions, "name" | "stake" | "prices" | "registerModels" | "bases" | "hub"> & { action: StakeAction; amount: bigint | null }): Promise<{ steps: Step[]; view: ProviderView; unbondingDone: boolean }> {
  const c = ctx(o);
  await assertDevnet(c.conn, o.allowLocalValidator);
  const before = await c.client.fetchProvider(c.authority);
  if (!before) throw new Error("this provider is not registered yet: run cusp-node register");
  let ix;
  if (o.action === "add") {
    if (!o.amount || o.amount <= 0n) throw new Error("stake add needs an amount");
    ix = await c.client.addStake(c.authority, o.amount);
  } else if (o.action === "unstake") {
    if (!o.amount || o.amount <= 0n) throw new Error("stake unstake needs an amount");
    if (o.amount > before.stake) throw new Error(`only ${before.stake} micro-USDC is staked`);
    ix = await c.client.requestUnstake(c.authority, o.amount);
  } else {
    if (!before.unbondingAmount) throw new Error("nothing is unbonding: run cusp-node stake unstake <amount> first");
    const now = Math.floor(Date.now() / 1000);
    if (before.unbondingAt > now) throw new Error(`${before.unbondingAmount} micro-USDC unbonds at ${new Date(before.unbondingAt * 1000).toISOString()}; withdraw after that`);
    ix = await c.client.withdrawStake(c.authority);
  }
  const steps = [await send(c, `${o.action === "add" ? "add_stake" : o.action === "unstake" ? "request_unstake" : "withdraw_stake"}${o.amount ? ` ${o.amount}` : ""}`, new Transaction().add(ix))];
  const view = (await c.client.fetchProvider(c.authority))!;
  return { steps, view, unbondingDone: view.unbondingAmount > 0n && view.unbondingAt <= Math.floor(Date.now() / 1000) };
}

/** "0.15" USDC per 1M tokens → 150000 micro-USDC. */
export function usdcPerMillion(s: string): bigint {
  if (!/^\d+(\.\d{1,6})?$/.test(s)) throw new Error(`price must be a decimal USDC amount per 1M tokens, got ${s}`);
  const [w, f = ""] = s.split(".");
  return BigInt(w!) * 1_000_000n + BigInt(f.padEnd(6, "0"));
}
