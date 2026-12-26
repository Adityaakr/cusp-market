/**
 * What a transaction does, in words, read from the transaction itself: shown by the built-in wallets before they sign.
 * Money that moves directly is spelled out; a call to a program is named by program, because what it does inside is not
 * in the transaction.
 */
import { AGENT_REGISTRY_8004_DEVNET } from "@cusp/sdk/agent-onchain";
import { COMPUTE_BUDGET_PROGRAM, CUSP_PROGRAM, STAKE_COINS } from "@cusp/sdk/provider-tx";
import { addr } from "./format";

const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const CHANNELS = "CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX";
const PROGRAMS: Record<string, string> = {
  [CUSP_PROGRAM]: "Calls the CUSP program",
  [CHANNELS]: "Calls the payment channels program",
  [AGENT_REGISTRY_8004_DEVNET]: "Calls the agent registry",
  [MEMO]: "Adds a note",
};

type Key = { toBase58(): string };
type Ix = { programId: Key; keys: { pubkey: Key }[]; data: unknown };

/** An integer amount with `decimals` places, without trailing zeros. */
function units(v: bigint, decimals: number): string {
  const s = v.toString().padStart(decimals + 1, "0");
  const frac = decimals ? s.slice(-decimals).replace(/0+$/, "") : "";
  return `${decimals ? s.slice(0, -decimals) : s}${frac ? `.${frac}` : ""}`;
}

function describe(ix: Ix): string | null {
  const program = ix.programId.toBase58();
  const data = Uint8Array.from(ix.data as Uint8Array);
  const view = new DataView(data.buffer);
  const key = (i: number) => addr(ix.keys[i]?.pubkey.toBase58());
  if (program === COMPUTE_BUDGET_PROGRAM) return null;
  if (program === TOKEN || program === TOKEN_2022) {
    if (data[0] === 12 && data.length === 10) {
      const mint = ix.keys[1]?.pubkey.toBase58();
      const coin = STAKE_COINS.some((c) => c.mint === mint) ? "USDC" : `of token ${addr(mint)}`;
      return `Sends ${units(view.getBigUint64(1, true), data[9]!)} ${coin} to ${key(2)}`;
    }
    if (data[0] === 3) return `Sends tokens from ${key(0)} to ${key(1)}`;
    if (data[0] === 4 || data[0] === 13) return `Lets ${key(data[0] === 4 ? 1 : 2)} spend your tokens`;
    if (data[0] === 6) return `Changes who controls ${key(0)}`;
    if (data[0] === 9) return `Closes the token account ${key(0)}`;
    return "Changes a token account";
  }
  if (program === SYSTEM) {
    if (data.length === 12 && view.getUint32(0, true) === 2) return `Sends ${units(view.getBigUint64(4, true), 9)} SOL to ${key(1)}`;
    return "Changes a Solana account";
  }
  if (program === ATA) return "Opens a token account";
  return PROGRAMS[program] ?? `Calls the program ${addr(program)}, which CUSP does not know`;
}

/** One line per thing the transaction does, in order. */
export function transactionLines(tx: { instructions: readonly unknown[] }): string[] {
  const lines = (tx.instructions as Ix[]).map(describe).filter((x): x is string => x !== null);
  return lines.length ? [...new Set(lines)] : ["Nothing that moves money"];
}
