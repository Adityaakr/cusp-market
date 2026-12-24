/**
 * Where a node keeps its state: `~/.cusp/node/` unless `CUSP_NODE_HOME` or `--home` says otherwise.
 *
 *   config.json        models, engine, gateway URL, provider authority (no secrets)
 *   receipt-key.json   the receipt key, a Solana CLI keypair file (64-byte JSON array), mode 0600
 *   authority.json     the provider authority wallet, only when `init` generated one, mode 0600
 *   state.json         live status written by `start`: connection, inflight, today's requests and earnings
 *   vouchers.json      the latest leg-2 voucher per channel
 */
import { homedir } from "node:os";
import { join } from "node:path";

export interface NodeHome {
  dir: string;
  config: string;
  receiptKey: string;
  authority: string;
  state: string;
  vouchers: string;
}

export function nodeHome(dir = process.env.CUSP_NODE_HOME || join(homedir(), ".cusp", "node")): NodeHome {
  return {
    dir,
    config: join(dir, "config.json"),
    receiptKey: join(dir, "receipt-key.json"),
    authority: join(dir, "authority.json"),
    state: join(dir, "state.json"),
    vouchers: join(dir, "vouchers.json"),
  };
}
