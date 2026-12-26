/** The passkey wallet's fixed parts, its recovery key, and what the built-in wallets say and ask before signing. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { PublicKey, SystemProgram, Transaction, TransactionInstruction, type Connection } from "@solana/web3.js";
import { STAKE_COINS } from "@cusp/sdk/provider-tx";
import { parseRecoveryKey } from "./browser-wallet.ts";
import { base58Encode, generateKeypair, sign, toHex, utf8, verify } from "./crypto.ts";
import { depositTransaction } from "./deposit.ts";
import { exportKey, passkeyProblem, PRF_SALT, readPasskeyHint, relyingPartyId, savePasskeyHint, walletFromPrf } from "./passkey.ts";
import { transactionLines } from "./tx-summary.ts";
import { askApproval, onApproval, type Approval } from "./wallet-approval.ts";
import { KNOWN_WALLETS, missingWallets } from "./wallet-list.ts";

test("one passkey answer always gives the same address: these values must never change", () => {
  assert.equal(toHex(PRF_SALT), "08ce0b2ece263ddd4d76b3dbce91325f10cc7b15f1c23608acfe2a396f97bc39");
  const w = walletFromPrf(new Uint8Array(32).fill(7));
  assert.equal(w.address, "H3a96HZmFEMm1oT7V7hRapzY9rVzPmC5rmMQtaGo5Cum");
  assert.notEqual(walletFromPrf(new Uint8Array(32).fill(8)).address, w.address);
  assert.ok(verify(base58Encode(sign(utf8("hi"), w.secret)), utf8("hi"), w.address));
  assert.throws(() => walletFromPrf(new Uint8Array(31)));
});

test("cusp.fi and its subdomains share one wallet; a lookalike does not", () => {
  assert.equal(relyingPartyId("cusp.fi"), "cusp.fi");
  assert.equal(relyingPartyId("www.cusp.fi"), "cusp.fi");
  assert.equal(relyingPartyId("evilcusp.fi"), "evilcusp.fi");
  assert.equal(relyingPartyId("localhost"), "localhost");
});

test("this browser remembers the address and the passkey's id, and nothing else", () => {
  const m = new Map<string, string>();
  const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  const w = generateKeypair();
  savePasskeyHint({ address: w.address, credentialId: "abc_-1", secret: "no" } as never, store);
  assert.deepEqual([...m.values()], [JSON.stringify({ address: w.address, credentialId: "abc_-1" })]);
  assert.deepEqual(readPasskeyHint(store), { address: w.address, credentialId: "abc_-1" });
  for (const bad of ["", "null", "{", '{"address":"x"}', `{"address":"${w.address}","credentialId":"<b>"}`]) {
    m.set("cusp.passkey", bad);
    assert.equal(readPasskeyHint(store), null, bad);
  }
});

test("a closed prompt can be retried; a passkey without the feature leads to the fallback", () => {
  assert.equal(passkeyProblem({ name: "NotAllowedError" }).problem, "cancelled");
  assert.equal(passkeyProblem({ name: "NotSupportedError" }).problem, "unsupported");
  assert.equal(passkeyProblem(new TypeError("x")).problem, "failed");
});

test("a recovery key opens the same wallet, in each form wallets write it", () => {
  const w = generateKeypair();
  const out = exportKey(w);
  assert.equal(parseRecoveryKey(` ${out}\n`).address, w.address);
  assert.equal(parseRecoveryKey(JSON.stringify([...w.secret, ...w.publicKey])).address, w.address);
  assert.equal(parseRecoveryKey(base58Encode(w.secret)).address, w.address);
  const mixed = base58Encode(Uint8Array.from([...w.secret, ...generateKeypair().publicKey]));
  assert.throws(() => parseRecoveryKey(mixed), /does not match/);
  for (const bad of ["", "hello", out.slice(0, -3), "[1,2,3]", '["a"]', "0OIl", w.address + w.address]) assert.throws(() => parseRecoveryKey(bad), Error, bad);
});

test("money that moves is spelled out, and an unknown program is called unknown", async () => {
  const me = new PublicKey(generateKeypair().address);
  const vault = new PublicKey(new Uint8Array(32).fill(3)).toBase58();
  const connection = { getLatestBlockhash: async () => ({ blockhash: PublicKey.default.toBase58() }) } as unknown as Connection;
  const tx = await depositTransaction(connection, { wallet: me, mint: STAKE_COINS[0].mint, tokenAccount: vault, amount: 12_500_000n, decimals: 6 });
  assert.deepEqual(transactionLines(tx), [`Sends 12.5 USDC to ${vault.slice(0, 4)}…${vault.slice(-4)}`]);
  const odd = await depositTransaction(connection, { wallet: me, mint: vault, tokenAccount: vault, amount: 1n, decimals: 0 });
  assert.match(transactionLines(odd)[0]!, /^Sends 1 of token /);
  const sol = new Transaction().add(SystemProgram.transfer({ fromPubkey: me, toPubkey: new PublicKey(vault), lamports: 1_500_000_000 } as never));
  assert.match(transactionLines(sol)[0]!, /^Sends 1\.5 SOL to /);
  const strange = new Transaction().add(new TransactionInstruction({ programId: new PublicKey(new Uint8Array(32).fill(9)), keys: [], data: new Uint8Array(3) as never }));
  assert.match(transactionLines(strange)[0]!, /CUSP does not know$/);
});

test("nothing is signed without the dialog, a failed try stays open, and a cancel drops a late signature", async () => {
  const spec = { title: "t", lines: ["l"], address: "a", approve: "ok" };
  await assert.rejects(askApproval(spec, async () => 1), /cannot ask/);
  let shown: Approval | null = null;
  const off = onApproval((a) => (shown = a));
  let tries = 0;
  const asked = askApproval(spec, async () => {
    if (++tries === 1) throw new Error("closed");
    return "signed";
  });
  assert.equal(tries, 0);
  assert.equal(await shown!.run(), "closed");
  assert.ok(shown);
  assert.equal(await shown!.run(), null);
  assert.equal(await asked, "signed");
  assert.equal(shown, null);

  let finish!: (v: string) => void;
  const late = askApproval(spec, () => new Promise<string>((r) => (finish = r)));
  const outcome = assert.rejects(late, /cancelled/);
  const running = shown!.run();
  shown!.cancel();
  finish("signed too late");
  await running;
  await outcome;
  off();
});

test("wallets not in this browser are offered once each, and open in their app on a phone", () => {
  assert.deepEqual(missingWallets(["phantom", "Glow"]).map((w) => w.name), ["Solflare", "Backpack", "Nightly"]);
  const page = "https://cusp.fi/app/credits#top-up";
  const link = KNOWN_WALLETS[0]!.browse!(page, "https://cusp.fi");
  assert.equal(link, "https://phantom.com/ul/browse/https%3A%2F%2Fcusp.fi%2Fapp%2Fcredits%23top-up?ref=https%3A%2F%2Fcusp.fi");
  for (const w of KNOWN_WALLETS) assert.match(w.install, /^https:\/\//);
});
