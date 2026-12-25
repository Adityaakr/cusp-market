/**
 * Every transaction the app hands a wallet, sent through the real Wallet Standard adapter to a wallet that reads the
 * bytes the way Phantom does: decode, check the signature count, sign, verify.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { test } from "node:test";
import { StandardWalletAdapter } from "@solana/wallet-standard-wallet-adapter-base";
import { PublicKey, VersionedTransaction, type Connection, type Transaction } from "@solana/web3.js";
import { registerBuyerAgent, updatePolicyHashIx } from "@cusp/sdk/agent-onchain";
import { agentTransaction } from "./agent-onchain.ts";
import { generateKeypair } from "./crypto.ts";
import { depositTransaction } from "./deposit.ts";
import { pastedTransactions, ProviderTxBuilder, STAKE_COINS, walletTransaction, type OfferSpec, type ProviderTx } from "./provider-tx.ts";

// The adapter counts a wallet as installed only in a browser.
Object.assign(globalThis, { window: globalThis, document: {} });

const { publicKey: pub, privateKey } = generateKeyPairSync("ed25519");
const address = new PublicKey(new Uint8Array(pub.export({ format: "der", type: "spki" }).subarray(-32)));
const WALLET = address.toBase58();
const BLOCKHASH = PublicKey.default.toBase58();
const NODE = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
const VAULT = new PublicKey(new Uint8Array(32).fill(3)).toBase58();
const connection = { rpcEndpoint: "https://api.devnet.solana.com", commitment: "confirmed", getLatestBlockhash: async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 1 }), sendRawTransaction: async () => "sent" } as unknown as Connection;

/** Sends through the adapter and returns what the wallet decoded. */
async function send(tx: Transaction, feature: "solana:signAndSendTransaction" | "solana:signTransaction"): Promise<VersionedTransaction> {
  let seen: VersionedTransaction | undefined;
  const read = (bytes: Uint8Array) => {
    seen = VersionedTransaction.deserialize(bytes);
    const slot = seen.message.staticAccountKeys.findIndex((k) => k.toBase58() === WALLET);
    assert.equal(slot, 0, "the wallet pays the fee");
    seen.signatures[0] = new Uint8Array(edSign(null, seen.message.serialize(), privateKey));
    return seen;
  };
  const account = { address: WALLET, publicKey: address.toBytes(), chains: ["solana:devnet"], features: [feature] };
  const features = {
    "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
    "standard:events": { version: "1.0.0", on: () => () => {} },
    [feature]:
      feature === "solana:signAndSendTransaction"
        ? { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signAndSendTransaction: async (i: { transaction: Uint8Array }) => [{ signature: read(i.transaction).signatures[0] }] }
        : { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: async (i: { transaction: Uint8Array }) => [{ signedTransaction: read(i.transaction).serialize() }] },
  };
  const wallet = { version: "1.0.0", name: "Test", icon: "data:image/png;base64,", chains: ["solana:devnet"], accounts: [account], features };
  const adapter = new StandardWalletAdapter({ wallet: wallet as never });
  await adapter.connect();
  assert.ok(await adapter.sendTransaction(tx, connection));
  return seen!;
}

const offer: OfferSpec = { model: "qwen/qwen3-8b", manifestRoot: "12".repeat(32), priceIn: 50_000n, priceOut: 200_000n, priceCached: 50_000n, contextLength: 32_768, maxOutput: 8_192, quantization: "int4", supports: { tools: true, json: true, reasoning: false } };
const builder = new ProviderTxBuilder(WALLET);
const provider = (o: Parameters<ProviderTxBuilder["plan"]>[0]) => walletTransaction(address, builder.plan(o)[0]!, BLOCKHASH);
const unsigned = (tx: Transaction) => Buffer.from((tx as unknown as { serialize(): Uint8Array }).serialize()).toString("base64");

const AGENT = generateKeypair();
/** What the gateway answers: the same instructions, unsigned, as base64. */
const fromGateway = (instructions: ProviderTx["instructions"], key?: typeof AGENT) =>
  agentTransaction({ transaction: unsigned(walletTransaction(address, { instructions } as ProviderTx, BLOCKHASH)), signers: [WALLET] }, WALLET, "registry", key);

const flows: [string, () => Transaction | Promise<Transaction>, number][] = [
  ...STAKE_COINS.map((c, i): [string, () => Promise<Transaction>, number] => [`top up, coin ${i + 1}`, () => depositTransaction(connection, { wallet: address, mint: c.mint, tokenAccount: VAULT, amount: 5_000_000n, decimals: 6 }), 1]),
  ["register and stake", () => provider({ register: { name: "n", stake: 10_000_000n } }), 1],
  ["register with a node's key", () => provider({ register: { name: "n", stake: 10_000_000n }, receiptKey: NODE }), 2],
  ["post prices, re-price", () => provider({ offers: [offer] }), 1],
  ["close an offer", () => walletTransaction(address, builder.closeOfferTx(offer.model, offer.manifestRoot), BLOCKHASH), 1],
  ["register an agent, its own key signing first", () => fromGateway(registerBuyerAgent({ agent: AGENT.address, owner: WALLET, collection: NODE, policyHash: "ab".repeat(32), uri: "https://x.test/card.json", link: "https://x.test/a" }), AGENT), 2],
  ["sign an agent's new rules", () => fromGateway([updatePolicyHashIx({ agent: AGENT.address, owner: WALLET, policyHash: "cd".repeat(32) })]), 1],
  ["pasted from the CLI", () => pastedTransactions(unsigned(provider({ offers: [offer] })), WALLET)[0]!, 1],
];

assert.equal(STAKE_COINS.length, 2, "both USDC mints are covered");
for (const [name, build, signers] of flows)
  for (const feature of ["solana:signAndSendTransaction", "solana:signTransaction"] as const)
    test(`${name}: a wallet can read, sign and send it (${feature.slice(7)})`, async () => {
      const seen = await send(await build(), feature);
      assert.equal(seen.signatures.length, signers);
      assert.equal(seen.message.header.numRequiredSignatures, signers);
    });

test("an agent's transaction for another wallet, or for another program, never reaches the wallet", () => {
  const t = { transaction: unsigned(provider({ offers: [offer] })), signers: [WALLET] };
  assert.throws(() => agentTransaction(t, WALLET, "registry"), /program it should not/);
  assert.throws(() => agentTransaction(t, NODE, "registry"), /another wallet/);
});
