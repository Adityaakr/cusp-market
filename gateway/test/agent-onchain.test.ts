/** The hand-built buyer-agent instructions (@cusp/sdk/agent-onchain) against the pinned 8004-solana SDK's own builder. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { AGENT_KEYS, AGENT_REGISTRY_8004_DEVNET, registerAgentIx, revokeAgentIx, setMetadataIx, updatePolicyHashIx } from "@cusp/sdk/agent-onchain";
import type { Ix } from "@cusp/sdk/provider-tx";

// Not part of the package's public entry, so they are read from its files.
import { IdentityInstructionBuilder } from "../node_modules/8004-solana/dist/core/instruction-builder.js";
import { PDAHelpers } from "../node_modules/8004-solana/dist/core/pda-helpers.js";

const program = new PublicKey(AGENT_REGISTRY_8004_DEVNET);
const [agent, owner, collection] = [1, 2, 3].map(() => Keypair.generate().publicKey);
const [a, o, col] = [agent!, owner!, collection!];
const theirs = new IdentityInstructionBuilder(program);

const same = (mine: Ix, t: TransactionInstruction) =>
  assert.deepEqual({ ...mine, data: Buffer.from(mine.data).toString("hex") }, { programId: t.programId.toBase58(), data: Buffer.from(t.data).toString("hex"), keys: t.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable })) });

test("register matches the registry's SDK", () => {
  const [root] = PDAHelpers.getRootConfigPDA(program);
  const [config] = PDAHelpers.getRegistryConfigPDA(col, program);
  const [account] = PDAHelpers.getAgentPDA(a, program);
  const uri = "https://api.cusp.fi/v1/agents/x/card.json";
  same(registerAgentIx({ agent: a.toBase58(), owner: o.toBase58(), collection: col.toBase58(), uri }), theirs.buildRegisterWithOptions(root, config, account, a, col, o, uri, true));
});

test("every metadata write matches the registry's SDK", () => {
  const [account] = PDAHelpers.getAgentPDA(a, program);
  const them = (key: string, value: string, immutable: boolean) => {
    const hash = createHash("sha256").update(key).digest().subarray(0, 16);
    const [entry] = PDAHelpers.getMetadataEntryPDA(a, hash, program);
    return theirs.buildSetMetadata(entry, account, a, o, hash, key, value, immutable);
  };
  const who = { agent: a.toBase58(), owner: o.toBase58() };
  same(setMetadataIx({ ...who, key: AGENT_KEYS.role, value: "buyer", immutable: true }), them(AGENT_KEYS.role, "buyer", true));
  same(updatePolicyHashIx({ ...who, policyHash: "ab".repeat(32) }), them(AGENT_KEYS.policyHash, "ab".repeat(32), false));
  same(revokeAgentIx(who), them(AGENT_KEYS.status, "revoked", true));
});
