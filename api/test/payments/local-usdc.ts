/**
 * A local mint at the mainnet USDC address for the localnet runs, so clients that only auto-pay known stablecoins
 * (the pay CLI) pay CUSP on a local validator. Writes `usdc-mint.json` (a solana-test-validator `--account` file:
 * 6 decimals, no freeze authority, mint authority = a per-run key) and that key's seed to `usdc-authority.hex`, both
 * in --dir (a run directory, never the repo). Nothing here touches a real cluster.
 *
 *   tsx test/payments/local-usdc.ts --dir <run dir>   → prints the mint address
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { bytesToHex } from "@noble/hashes/utils";

import { concat, pubkeyBytes, toBase64, TOKEN_PROGRAM, u32le, u64le, u8 } from "../../src/payments/solana";

import { newKey } from "./localnet-kit";

export const MAINNET_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

const { values: args } = parseArgs({ options: { dir: { type: "string" } } });
if (!args.dir) throw new Error("usage: local-usdc.ts --dir <run dir>");
mkdirSync(args.dir, { recursive: true });
const authority = newKey();
// SPL Token Mint: COption<authority>, supply, decimals, is_initialized, COption<freeze authority>.
const data = concat(u32le(1), pubkeyBytes(authority.publicKey), u64le(0n), u8(6), u8(1), u32le(0), new Uint8Array(32));
const account = { pubkey: MAINNET_USDC, account: { lamports: 1_461_600, data: [toBase64(data), "base64"], owner: TOKEN_PROGRAM, executable: false, rentEpoch: 0, space: data.length } };
writeFileSync(join(args.dir, "usdc-mint.json"), JSON.stringify(account, null, 2));
writeFileSync(join(args.dir, "usdc-authority.hex"), bytesToHex(authority.seed) + "\n", { mode: 0o600 });
console.log(MAINNET_USDC);
