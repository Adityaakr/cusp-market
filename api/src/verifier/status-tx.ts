/** What `POST /v1/verifier/status` relays: exactly one `set_provider_status`, to Probation or Active, for the named provider. */
import { CUSP_V2_PROGRAM, providerAddress } from "../chain/registry";
import { decodeTransaction } from "../payments/solana";

/** sdk/src/program/idl/cusp.json; a test keeps them equal. */
export const SET_PROVIDER_STATUS_DISCRIMINATOR = Uint8Array.of(55, 181, 28, 62, 63, 65, 48, 141);
const ALLOWED: Record<number, string> = { 1: "probation", 2: "active" };

/** The status it sets. Throws on anything else. */
export function checkStatusTx(wire: Uint8Array, provider: string, programId = CUSP_V2_PROGRAM): string {
  const tx = decodeTransaction(wire);
  if (tx.version !== "legacy") throw new Error("a legacy transaction is expected");
  const ix = tx.instructions[0];
  if (tx.instructions.length !== 1 || !ix || tx.keys[ix.programIndex] !== programId) throw new Error("exactly one instruction of the CUSP program is expected");
  if (ix.data.length !== 41 || !SET_PROVIDER_STATUS_DISCRIMINATOR.every((b, i) => ix.data[i] === b)) throw new Error("only set_provider_status is relayed");
  if (tx.keys[ix.accounts[2] ?? -1] !== providerAddress(provider, programId)) throw new Error("the transaction is about another provider");
  const status = ALLOWED[ix.data[8]!];
  if (!status) throw new Error("only a move to probation or active is relayed");
  return status;
}
