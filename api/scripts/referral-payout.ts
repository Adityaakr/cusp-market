/**
 * Pays the referral payouts a gateway has written down, from a machine that holds the operator key, for a gateway that
 * does not. The rules, the amounts and the record stay with the gateway (src/referrals); this only signs and sends.
 *
 *   CUSP_ADMIN_TOKEN=... tsx scripts/referral-payout.ts --gateway URL --key FILE [--rpc URL] [--send]
 *
 * Without --send it lists what is open and signs nothing. FILE is a solana-keygen keypair, read here and never printed
 * or stored. Devnet only: mainnet is refused by its URL and its genesis hash before anything is signed.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { JsonRpc, keySigner } from "../src/payments/solana";
import { assertDevnet, sendPayouts, type Payout, type PayoutStore } from "../src/referrals/payouts";

const { values: f } = parseArgs({ options: { gateway: { type: "string" }, key: { type: "string" }, rpc: { type: "string", default: "https://api.devnet.solana.com" }, send: { type: "boolean", default: false } } });
const token = process.env.CUSP_ADMIN_TOKEN;
const fail = (m: string): never => {
  console.error(m);
  process.exit(1);
};

async function main() {
  if (!f.gateway || !token) return fail("usage: CUSP_ADMIN_TOKEN=... tsx scripts/referral-payout.ts --gateway URL --key FILE [--rpc URL] [--send]");
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const r = await fetch(`${f.gateway!.replace(/\/$/, "")}/v1/admin/referrals/payouts${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!r.ok) throw new Error(`gateway answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return (await r.json()) as T;
  };
  const { mint, data } = await call<{ mint: string; data: Payout[] }>("GET", "");
  for (const p of data) console.log(`open: ${p.amountMicro} micro-USDC to ${p.payee}${p.signature ? ` (sent as ${p.signature})` : ""}`);
  if (!data.length) return console.log("nothing to pay");
  if (!f.send) return console.log("not sent: add --send to pay");
  if (!f.key) return fail("--key FILE is needed to pay");

  const rpc = new JsonRpc(f.rpc!, { retries: 4 });
  await assertDevnet(rpc);
  const store: PayoutStore = {
    open: async () => data,
    claim: async (p, signature, h) => (await call<{ claimed: boolean }>("POST", "/claim", { id: p.id, previous: p.signature, signature, last_valid_height: h })).claimed,
    settle: async (p, signature) => {
      // The gateway checks the chain itself, and may see the transaction a little later than this machine.
      for (let i = 0; ; i++) {
        try {
          return void (await call("POST", "/settle", { id: p.id, signature }));
        } catch (e) {
          if (i >= 8) throw e;
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
    },
  };
  let payer;
  try {
    payer = keySigner(Uint8Array.from(JSON.parse(readFileSync(f.key, "utf8")) as number[]).slice(0, 32));
  } catch {
    return fail("the key file could not be read as a keypair"); // never the parser's message: it quotes the file
  }
  console.log(`paying from ${payer.publicKey}`);
  const done = await sendPayouts(store, rpc, payer, mint, data.length);
  for (const r of done) console.log(`${r.state}: ${r.amountMicro} micro-USDC to ${r.payee}${r.signature ? ` https://explorer.solana.com/tx/${r.signature}?cluster=devnet` : ""}${r.detail ? ` (${r.detail})` : ""}`);
  if (done.some((r) => r.state === "failed")) process.exit(1);
}
main().catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)));
