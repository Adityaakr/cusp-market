/**
 * The transactions that put a provider on CUSP program v2: register (stake and receipt key), post or re-price offers,
 * close one, add stake. The one place they are built: `cusp-node register` and `cusp-node offer` (node/src/register.ts)
 * and the provider dashboard (lib/cusp/provider-tx.ts) both wrap what this returns in their own web3.js, so what the
 * CLI prints and what a wallet signs in the app cannot differ.
 *
 * No web3.js and no Anchor here: the site and the node bundle different versions of the first, and the second is too
 * big for a page. test/provider-tx.test.ts checks every instruction against the Anchor client (src/program/client.ts).
 */
import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha2";

import { decodeBase58, encodeBase58 } from "./base58";

export const CUSP_PROGRAM = "84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

/** Coins a provider can stake: the one the program settles in, and Circle's, which its admin allowed. */
export const STAKE_COINS = [
  { mint: "2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum", name: "CUSP USDC", flag: "cusp" },
  { mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", name: "Circle USDC", flag: "circle" },
] as const;
export const SETTLEMENT_MINT: string = STAKE_COINS[0].mint;

/** The program's licence class for a licence nobody has checked. */
const LICENCE_UNKNOWN = 0;

/** Anchor instruction discriminators, as hex. */
export const PROVIDER_INSTRUCTIONS = {
  register_provider: "fed136b82ec56d4e",
  add_receipt_key: "0c0f96c55b787fbb",
  upsert_offer: "983d6de0977c21d7",
  close_offer: "bf484323efd16184",
  add_stake: "3a87bd69a078a5e0",
  request_unstake: "2c9a6efda0ca3622",
  withdraw_stake: "9908168a69b05742",
  register_model: "6fec5d1fc3d28e7d",
} as const;
export type ProviderInstruction = keyof typeof PROVIDER_INSTRUCTIONS;

export interface Ix {
  programId: string;
  keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: Uint8Array;
}

export interface OfferSpec {
  model: string;
  manifestRoot: string;
  /** Micro-USDC per 1M tokens. */
  priceIn: bigint;
  priceOut: bigint;
  priceCached: bigint;
  contextLength: number;
  maxOutput: number;
  quantization: string;
  supports: { tools: boolean; json: boolean; reasoning: boolean };
  /** A community model the program has no entry for yet: its entry is created in front of the offer. */
  newModel?: boolean;
}

/** One transaction: its instructions and what it does, for whoever signs it. */
export interface ProviderTx {
  kind: "register" | "add_key" | "add_stake" | "offers" | "close_offer";
  instructions: Ix[];
  /** The receipt key that signs beside the wallet, if any. */
  receiptKey: string | null;
  /** The models whose offers it posts or closes. */
  models: string[];
}

export const utf8 = (s: string) => new TextEncoder().encode(s);
export function bytesOfHex(hex: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) throw new Error("not hex");
  return Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));
}
export const hexOfBytes = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
const u8 = (n: number) => Uint8Array.of(n);
const u32 = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
/** A Borsh string: u32 length, then the bytes. */
export const str = (s: string) => concat(u32(utf8(s).length), utf8(s));
function root32(hex: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error(`manifest root must be 64 hex characters: ${hex}`);
  return bytesOfHex(hex);
}

function onCurve(b: Uint8Array): boolean {
  try {
    ed25519.ExtendedPoint.fromHex(b);
    return true;
  } catch {
    return false;
  }
}

/** The program-derived address for these seeds. */
export function derive(seeds: Uint8Array[], programId: string): string {
  const tail = concat(decodeBase58(programId), utf8("ProgramDerivedAddress"));
  for (let bump = 255; bump >= 0; bump--) {
    const h = sha256(concat(...seeds, Uint8Array.of(bump), tail));
    if (!onCurve(h)) return encodeBase58(h);
  }
  throw new Error("no program address for these seeds");
}
const pda = (programId: string, seed: string, ...rest: Uint8Array[]) => derive([utf8(seed), ...rest], programId);

/** The program's entry for a model build. An offer needs it to exist. */
export const modelEntry = (manifestRoot: string, programId = CUSP_PROGRAM): string => pda(programId, "model", root32(manifestRoot));
export const providerAccount = (wallet: string, programId = CUSP_PROGRAM): string => pda(programId, "provider", decodeBase58(wallet));
/** The token account holding a provider's stake. */
export const stakeVault = (wallet: string, programId = CUSP_PROGRAM): string => pda(programId, "stake", decodeBase58(wallet));
/** The entry that ties a receipt key to its one provider. */
export const receiptKeyAccount = (key: string, programId = CUSP_PROGRAM): string => pda(programId, "rkey", decodeBase58(key));
/** The account holding the receipts root of one unix hour (anchor kind 0). */
export const receiptsAnchorAccount = (epoch: number, programId = CUSP_PROGRAM): string => pda(programId, "anchor", Uint8Array.of(0), u64(BigInt(epoch)));

/** Account flags: `s` signs, `w` is written. */
type Account = [pubkey: string, flags: "" | "s" | "w" | "ws"];

export class ProviderTxBuilder {
  /** The provider authority: signs and pays. */
  readonly wallet: string;
  readonly programId: string;
  /** The program's settlement mint (its config). Another stake mint has to be named to the program. */
  readonly settlementMint: string;

  constructor(wallet: string, programId: string = CUSP_PROGRAM, settlementMint: string = SETTLEMENT_MINT) {
    this.wallet = wallet;
    this.programId = programId;
    this.settlementMint = settlementMint;
  }

  private ix(name: ProviderInstruction, args: Uint8Array[], accounts: Account[]): Ix {
    return { programId: this.programId, data: concat(bytesOfHex(PROVIDER_INSTRUCTIONS[name]), ...args), keys: accounts.map(([pubkey, f]) => ({ pubkey, isSigner: f.includes("s"), isWritable: f.includes("w") })) };
  }
  private at(seed: string, ...rest: Uint8Array[]): string {
    return pda(this.programId, seed, ...rest);
  }
  private get walletBytes() {
    return decodeBase58(this.wallet);
  }
  private get provider() {
    return this.at("provider", this.walletBytes);
  }
  private stakeAccounts(mint: string): Account[] {
    return [
      [this.at("stake", this.walletBytes), "w"],
      [derive([this.walletBytes, decodeBase58(TOKEN_PROGRAM), decodeBase58(mint)], ATA_PROGRAM), "w"],
      [mint, ""],
      [TOKEN_PROGRAM, ""],
    ];
  }

  registerProvider(o: { name: string; stake: bigint; mint?: string }): Ix {
    const mint = o.mint ?? this.settlementMint;
    const extra: Account[] = mint === this.settlementMint ? [] : [[this.at("stake_mint", decodeBase58(mint)), ""]];
    return this.ix("register_provider", [str(o.name), str(""), new Uint8Array(32), u64(o.stake)], [[this.wallet, "ws"], [this.at("config"), "w"], [this.provider, "w"], ...this.stakeAccounts(mint), [SYSTEM_PROGRAM, ""], ...extra]);
  }

  addReceiptKey(key: string): Ix {
    return this.ix("add_receipt_key", [], [[this.wallet, "ws"], [key, "s"], [this.at("config"), ""], [this.provider, "w"], [this.at("rkey", decodeBase58(key)), "w"], [SYSTEM_PROGRAM, ""]]);
  }

  upsertOffer(o: Omit<OfferSpec, "model">): Ix {
    if (o.priceCached > o.priceIn) throw new Error("the cached-token price must not exceed the input price");
    const root = root32(o.manifestRoot);
    const flags = 8 | (o.supports.tools ? 1 : 0) | (o.supports.json ? 2 : 0) | (o.supports.reasoning ? 4 : 0);
    return this.ix("upsert_offer", [root, u64(o.priceIn), u64(o.priceOut), u64(o.priceCached), u32(o.contextLength), u32(o.maxOutput), str(o.quantization), u32(flags)], [[this.wallet, "ws"], [this.at("config"), ""], [this.provider, "w"], [this.at("model", root), ""], [this.offer(root), "w"], [SYSTEM_PROGRAM, ""]]);
  }

  /**
   * The program's entry for a community model, which an offer needs. The key is the file's fingerprint, so two providers
   * serving the same file share one entry; it names no Hugging Face repo, because CUSP checked none.
   */
  registerCommunityModel(o: Pick<OfferSpec, "model" | "manifestRoot" | "quantization">): Ix {
    const root = root32(o.manifestRoot);
    return this.ix(
      "register_model",
      [root, str(o.model), str("community"), new Uint8Array(20), root, u8(LICENCE_UNKNOWN), str(o.quantization), new Uint8Array(32)],
      [[this.wallet, "ws"], [this.at("config"), "w"], [this.at("model", root), "w"], [this.at("devvault", root), "w"], [this.at("devvault_usdc", root), "w"], [this.settlementMint, ""], [TOKEN_PROGRAM, ""], [SYSTEM_PROGRAM, ""]],
    );
  }

  closeOffer(manifestRoot: string): Ix {
    return this.ix("close_offer", [], [[this.wallet, "s"], [this.provider, "w"], [this.offer(root32(manifestRoot)), "w"]]);
  }

  addStake(o: { amount: bigint; mint?: string }): Ix {
    return this.ix("add_stake", [u64(o.amount)], [[this.wallet, "s"], [this.at("config"), ""], [this.provider, "w"], ...this.stakeAccounts(o.mint ?? this.settlementMint)]);
  }

  private offer(root: Uint8Array): string {
    return this.at("offer", this.walletBytes, root);
  }

  /**
   * What is missing, in the order it has to land: the registration (or the key alone, for another node), more stake,
   * then the offers, several to a transaction when they fit.
   */
  plan(o: { register?: { name: string; stake: bigint; mint?: string } | null; receiptKey?: string | null; addStake?: { amount: bigint; mint?: string } | null; offers?: OfferSpec[] }): ProviderTx[] {
    const out: ProviderTx[] = [];
    const key = o.receiptKey ?? null;
    if (o.register || key) out.push({ kind: o.register ? "register" : "add_key", receiptKey: key, models: [], instructions: [...(o.register ? [this.registerProvider(o.register)] : []), ...(key ? [this.addReceiptKey(key)] : [])] });
    if (o.addStake) out.push({ kind: "add_stake", receiptKey: null, models: [], instructions: [this.addStake(o.addStake)] });
    let batch: ProviderTx | null = null;
    for (const x of o.offers ?? []) {
      const ixs = [...(x.newModel ? [this.registerCommunityModel(x)] : []), this.upsertOffer(x)];
      if (batch && transactionBytes(this.wallet, [...batch.instructions, ...ixs]) <= MAX_TRANSACTION_BYTES) {
        batch.instructions.push(...ixs);
        batch.models.push(x.model);
      } else out.push((batch = { kind: "offers", receiptKey: null, models: [x.model], instructions: ixs }));
    }
    return out;
  }

  closeOfferTx(model: string, manifestRoot: string): ProviderTx {
    return { kind: "close_offer", receiptKey: null, models: [model], instructions: [this.closeOffer(manifestRoot)] };
  }
}

export const MAX_TRANSACTION_BYTES = 1232;

/** The size of a legacy transaction with these instructions, signatures included. */
export function transactionBytes(feePayer: string, instructions: Ix[]): number {
  const short = (n: number) => (n < 0x80 ? 1 : n < 0x4000 ? 2 : 3);
  const signers = new Set([feePayer]);
  const keys = new Set([feePayer]);
  let body = 0;
  for (const i of instructions) {
    keys.add(i.programId);
    for (const k of i.keys) {
      keys.add(k.pubkey);
      if (k.isSigner) signers.add(k.pubkey);
    }
    body += 1 + short(i.keys.length) + i.keys.length + short(i.data.length) + i.data.length;
  }
  return short(signers.size) + 64 * signers.size + 3 + short(keys.size) + 32 * keys.size + 32 + short(instructions.length) + body;
}
