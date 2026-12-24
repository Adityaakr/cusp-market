/**
 * The operator's side of a usage report: anchor the day's usage root (`anchor_epoch` kind Usage) with the sha256 of
 * the published leaf file, then `fund_dev_vaults` with each model's developer share, paid from the operator's USDC
 * account. The verifier computes the report (claims/usage.ts); the operator key signs. Idempotent per epoch: an anchor
 * with the same root is reused, and the program funds a vault at most once per epoch.
 */
import { createHash } from "node:crypto";

import { canonicalJson } from "@cusp/sdk/canonical";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, sendAndConfirmTransaction, Transaction } from "@solana/web3.js";

import type { Report } from "../api/contract";
import { decodeAnchor } from "./anchor";
import { anchorEpochIx, AnchorKind, assertNotMainnet, CUSP_PROGRAM_V2, fundDevVaultsIx, pdas } from "./program";

type UsageReport = Pick<Report & { kind: "usage" }, "epoch" | "root" | "totalMicro" | "entries">;

export const USAGE_FILE_SCHEMA = "cusp.usage/1";
/** Entries per fund_dev_vaults transaction (two accounts each; keeps the transaction under the size limit). */
const PER_TX = 8;

export function usageLeafFile(u: UsageReport): { text: string; hash: string } {
  const entries = [...u.entries].sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
  const text = canonicalJson({ schema: USAGE_FILE_SCHEMA, epoch: u.epoch, root: u.root, totalMicro: u.totalMicro, entries });
  return { text, hash: createHash("sha256").update(text).digest("hex") };
}

export async function fundFromUsage(c: Connection, operator: Keypair, u: UsageReport, o: { uri: string; usdcMint: PublicKey; source?: PublicKey; program?: PublicKey; log?: (s: string) => void }): Promise<{ anchor: { signature: string | null; reused: boolean }; funded: { signature: string; entries: number; amountMicro: string }[] }> {
  await assertNotMainnet(c);
  const program = o.program ?? CUSP_PROGRAM_V2;
  const log = o.log ?? (() => undefined);
  const send = (ix: Parameters<Transaction["add"]>[0]) => sendAndConfirmTransaction(c, new Transaction().add(ix), [operator], { commitment: "confirmed" });
  const file = usageLeafFile(u);
  const existing = await c.getAccountInfo(pdas.anchor(AnchorKind.Usage, u.epoch, program), "confirmed");
  let signature: string | null = null;
  if (existing) {
    const a = decodeAnchor(Buffer.from(existing.data));
    if (a.root !== u.root) throw new Error(`usage epoch ${u.epoch} is already anchored with root ${a.root}, not ${u.root}`);
  } else {
    signature = await send(anchorEpochIx({ poster: operator.publicKey, kind: AnchorKind.Usage, epoch: u.epoch, root: u.root, leavesHash: file.hash, uri: o.uri, count: u.entries.length, program }));
    log(`anchored usage epoch ${u.epoch}: ${signature}`);
  }
  const source = o.source ?? getAssociatedTokenAddressSync(o.usdcMint, operator.publicKey);
  const funded = [];
  const payable = u.entries.filter((e) => BigInt(e.amountMicro) > 0n);
  for (let i = 0; i < payable.length; i += PER_TX) {
    const chunk = payable.slice(i, i + PER_TX).map((e) => ({ manifestRoot: e.manifestRoot, amountMicro: BigInt(e.amountMicro) }));
    const sig = await send(fundDevVaultsIx({ operator: operator.publicKey, usdcMint: o.usdcMint, source, epoch: u.epoch, entries: chunk, program }));
    const amount = chunk.reduce((a, e) => a + e.amountMicro, 0n);
    log(`funded ${chunk.length} vaults with ${amount} micro-USDC: ${sig}`);
    funded.push({ signature: sig, entries: chunk.length, amountMicro: amount.toString() });
  }
  return { anchor: { signature, reused: !!existing }, funded };
}
