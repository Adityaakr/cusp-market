/**
 * Operator CLI for CUSP program v2, used by scripts/deploy-devnet.sh. Refuses any cluster that is not devnet (or a
 * local validator with --local).
 *
 *   tsx src/program/cli.ts status        [--rpc URL]
 *   tsx src/program/cli.ts init-config   --payer KEYPAIR --usdc-mint MINT --admin KEY --operator KEY
 *                                        --attestors K1[,K2,K3] --claim-verifier KEY --pauser KEY [--rpc URL]
 *   tsx src/program/cli.ts set-usdc-mint --admin-keypair KEYPAIR --usdc-mint MINT [--rpc URL]
 *   tsx src/program/cli.ts set-role      --admin-keypair KEYPAIR --role operator|attestor|claimVerifier|pauser --key KEY
 *                                        [--slot N] [--rpc URL]
 *   tsx src/program/cli.ts set-claim-window --admin-keypair KEYPAIR --secs N [--rpc URL]
 *
 * Both are idempotent: `init-config` does nothing once the config exists (except switching to --usdc-mint when the
 * config holds another mint and --payer is its admin); `set-usdc-mint` does nothing when the mint already matches.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";

import { CuspProgramClient } from "./client";
import { CUSP_V2_PROGRAM_ID, DEVNET_GENESIS_HASH, DEVNET_PARAMS, DEVNET_RPC, type Role } from "./constants";

function args(argv: string[]) {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[a.slice(2)] = "true";
    else out[a.slice(2)] = argv[++i];
  }
  return out;
}

const need = (o: Record<string, string>, k: string) => {
  if (!o[k]) throw new Error(`--${k} is required`);
  return o[k];
};
const keypair = (path: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));

export async function connect(rpc: string, local = false): Promise<Connection> {
  const c = new Connection(rpc, "confirmed");
  if (!local) {
    const g = await c.getGenesisHash();
    if (g !== DEVNET_GENESIS_HASH) throw new Error(`refusing: ${rpc} is not devnet (genesis ${g})`);
  }
  return c;
}

async function status(client: CuspProgramClient) {
  const info = await client.connection.getAccountInfo(client.programId);
  console.log(`program     ${client.programId.toBase58()} ${info ? "deployed" : "not deployed"}`);
  if (!(await client.configExists())) {
    console.log("config      not initialized");
    return;
  }
  const c = await client.fetchConfig();
  console.log(`config      ${c.address.toBase58()}`);
  console.log(`admin       ${c.admin.toBase58()}`);
  console.log(`operator    ${c.operator.toBase58()}`);
  console.log(`attestors   ${c.attestors.map((a) => a.toBase58()).join(", ")}`);
  console.log(`claim ver.  ${c.claimVerifier.toBase58()}`);
  console.log(`pauser      ${c.pauser.toBase58()}`);
  console.log(`usdc mint   ${c.usdcMint.toBase58()}`);
  console.log(`params      fee ${c.feeBps} bps, dev share ${c.devShareBps} bps, max royalty ${c.maxRoyaltyBps} bps, min stake ${c.minStake}, unbonding ${c.unbondingSecs}s, claim window ${c.claimWindowSecs}s, sweep ${c.unclaimedSweepSecs}s`);
  console.log(`state       ${c.paused ? "paused" : "live"}, ${c.providers} providers, ${c.models} models`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const o = args(rest);
  const local = o.local === "true";
  const connection = await connect(o.rpc ?? DEVNET_RPC, local);
  const client = new CuspProgramClient(connection, o.program ? new PublicKey(o.program) : CUSP_V2_PROGRAM_ID);

  if (cmd === "status") return status(client);
  if (cmd === "set-usdc-mint") {
    const admin = keypair(need(o, "admin-keypair"));
    const mint = new PublicKey(need(o, "usdc-mint"));
    const c = await client.fetchConfig();
    if (c.usdcMint.equals(mint)) {
      console.log(`usdc mint already ${mint.toBase58()}`);
      return;
    }
    const ix = await client.setUsdcMint(admin.publicKey, mint);
    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [admin], { commitment: "confirmed" });
    console.log(`set_usdc_mint ${sig}`);
    return status(client);
  }
  if (cmd === "set-role") {
    const admin = keypair(need(o, "admin-keypair"));
    const role = need(o, "role") as Role;
    if (!["operator", "attestor", "claimVerifier", "pauser"].includes(role)) throw new Error(`unknown role ${role}`);
    const key = new PublicKey(need(o, "key"));
    const slot = Number(o.slot ?? 0);
    const c = await client.fetchConfig();
    const current = role === "operator" ? c.operator : role === "claimVerifier" ? c.claimVerifier : role === "pauser" ? c.pauser : c.attestors[slot];
    if (current?.equals(key)) {
      console.log(`${role}${role === "attestor" ? ` slot ${slot}` : ""} already ${key.toBase58()}`);
      return;
    }
    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(await client.setRole(admin.publicKey, role, key, slot)), [admin], { commitment: "confirmed" });
    console.log(`set_role ${role}${role === "attestor" ? ` slot ${slot}` : ""} ${key.toBase58()} ${sig}`);
    return status(client);
  }
  if (cmd === "set-claim-window") {
    const admin = keypair(need(o, "admin-keypair"));
    const secs = Number(need(o, "secs"));
    if (!Number.isInteger(secs) || secs <= 0) throw new Error("--secs must be a positive integer");
    const c = await client.fetchConfig();
    if (c.claimWindowSecs === secs) {
      console.log(`claim window already ${secs}s`);
      return;
    }
    const params = { feeBps: c.feeBps, devShareBps: c.devShareBps, maxRoyaltyBps: c.maxRoyaltyBps, minStake: c.minStake, unbondingSecs: c.unbondingSecs, claimWindowSecs: secs, unclaimedSweepSecs: c.unclaimedSweepSecs };
    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(await client.updateConfig(admin.publicKey, params)), [admin], { commitment: "confirmed" });
    console.log(`update_config claim window ${secs}s ${sig}`);
    return status(client);
  }
  if (cmd === "init-config") {
    if (await client.configExists()) {
      console.log("init_config already done");
      const c = await client.fetchConfig();
      const want = new PublicKey(need(o, "usdc-mint"));
      if (!c.usdcMint.equals(want)) {
        const admin = keypair(need(o, "payer"));
        if (!admin.publicKey.equals(c.admin)) throw new Error(`config mint is ${c.usdcMint.toBase58()}, not ${want.toBase58()}, and --payer is not the admin`);
        const sig = await sendAndConfirmTransaction(connection, new Transaction().add(await client.setUsdcMint(admin.publicKey, want)), [admin], { commitment: "confirmed" });
        console.log(`set_usdc_mint ${sig}`);
      }
      return status(client);
    }
    const payer = keypair(need(o, "payer"));
    const ix = await client.initConfig(
      payer.publicKey,
      new PublicKey(need(o, "usdc-mint")),
      new PublicKey(need(o, "admin")),
      {
        operator: new PublicKey(need(o, "operator")),
        attestors: need(o, "attestors").split(",").filter(Boolean).map((k) => new PublicKey(k)),
        claimVerifier: new PublicKey(need(o, "claim-verifier")),
        pauser: new PublicKey(need(o, "pauser")),
      },
      DEVNET_PARAMS,
    );
    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [payer], { commitment: "confirmed" });
    console.log(`init_config ${sig}`);
    return status(client);
  }
  throw new Error(`unknown command ${cmd ?? ""}: use status, init-config, set-usdc-mint, set-role or set-claim-window`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
