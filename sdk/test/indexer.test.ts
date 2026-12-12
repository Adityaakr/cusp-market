import assert from "node:assert/strict";
import { test } from "node:test";

import { AnchorProvider, Program, type Idl } from "@anchor-lang/core";
import BN from "bn.js";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";

import { createCuspClient, CUSP_IDL, forbidGetProgramAccounts, indexerAccounts, type AccountSource, type IndexedNamespace, type MemcmpFilter } from "../src/index";

// The coder exactly as CuspClient builds it (Program converts IDL names to camelCase).
const coder = new Program(CUSP_IDL as unknown as Idl, new AnchorProvider(new Connection("http://127.0.0.1:1"), { publicKey: PublicKey.default } as never, {})).coder.accounts;
const key = () => Keypair.generate().publicKey;

async function channelBytes(c: { block: PublicKey; owner: PublicKey; deposited: number; settled: number }): Promise<Buffer> {
  return coder.encode("channel", {
    block: c.block,
    owner: c.owner,
    rentPayer: c.owner,
    signer: c.owner,
    policy: { mode: { selfCustody: {} }, maxSettlePerHour: new BN(0), signerExpiresAt: new BN(0) },
    vault: key(),
    deposited: new BN(c.deposited),
    settled: new BN(c.settled),
    missed: new BN(0),
    pendingCumulative: new BN(c.settled),
    pendingSince: new BN(0),
    rateWindowStart: new BN(0),
    rateWindowSettled: new BN(0),
    refundPaid: false,
    closeRequestedAt: new BN(0),
    closeHaltBase: new BN(0),
    openedAt: new BN(1_700_000_000),
    bump: 255,
    vaultBump: 254,
  });
}

// A connection that never touches the network: getSlot is stubbed, getProgramAccounts forbidden.
function offlineConnection(slot = 1234): Connection {
  const c = forbidGetProgramAccounts(new Connection("http://127.0.0.1:1", "confirmed"));
  (c as unknown as { getSlot: () => Promise<number> }).getSlot = async () => slot;
  return c;
}

test("indexer source: kind, memcmp and min_slot go in the query; raw bytes come back", async () => {
  const urls: string[] = [];
  const data = Buffer.from([1, 2, 3]);
  const pk = key();
  const src = indexerAccounts("http://idx/", {
    connection: offlineConnection(777),
    fetch: (async (u: string) => {
      urls.push(u);
      return new Response(JSON.stringify({ slot: 800, accounts: [{ pubkey: pk.toBase58(), lamports: 1, slot: 790, kind: "Channel", data: data.toString("base64") }] }));
    }) as typeof fetch,
  });
  const rows = await src.all("channel", [{ memcmp: { offset: 40, bytes: pk.toBase58() } }]);
  assert.equal(urls.length, 1);
  const u = new URL(urls[0]);
  assert.equal(u.pathname, "/v1/accounts");
  assert.equal(u.searchParams.get("kind"), "Channel");
  assert.deepEqual(u.searchParams.getAll("memcmp"), [`40:${pk.toBase58()}`]);
  assert.equal(u.searchParams.get("min_slot"), "777");
  assert.deepEqual(rows, [{ publicKey: pk, data, slot: 790 }]);
  assert.equal(src.calls, 1);
});

test("indexer source: waits out a behind indexer (503), fails fast on other errors, gives up after waitMs", async () => {
  let n = 0;
  const behindThenOk = indexerAccounts("http://idx", {
    waitMs: 5_000,
    fetch: (async () => (++n < 3 ? new Response("behind", { status: 503 }) : new Response(JSON.stringify({ slot: 1, accounts: [] })))) as typeof fetch,
  });
  assert.deepEqual(await behindThenOk.all("block", []), []);
  assert.equal(n, 3);
  const bad = indexerAccounts("http://idx", { fetch: (async () => new Response("nope", { status: 400 })) as typeof fetch });
  await assert.rejects(bad.all("block", []), /HTTP 400/);
  const down = indexerAccounts("http://idx", { waitMs: 150, fetch: (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch });
  await assert.rejects(down.all("block", []), /not ready after 150 ms/);
  await assert.rejects(indexerAccounts("http://idx", { freshness: "rpc-slot" }).all("block", []), /needs a connection/);
});

test("CuspClient list calls read the configured source and decode with the program's coder", async () => {
  const block = key();
  const [alice, bob] = [key(), key()];
  const chans = [
    { address: key(), block, owner: alice, deposited: 1_000, settled: 250 },
    { address: key(), block, owner: bob, deposited: 500, settled: 0 },
  ];
  const seen: { ns: IndexedNamespace; filters: MemcmpFilter[] }[] = [];
  const source: AccountSource = {
    async all(ns, filters) {
      seen.push({ ns, filters });
      const owner = filters.find((f) => f.memcmp.offset === 40)?.memcmp.bytes;
      return Promise.all(chans.filter((c) => !owner || c.owner.toBase58() === owner).map(async (c) => ({ publicKey: c.address, data: await channelBytes(c), slot: 1 })));
    },
  };
  const client = createCuspClient({ connection: offlineConnection(), accounts: source });
  const all = await client.listChannels();
  assert.equal(all.length, 2);
  const mine = await client.listChannels({ owner: alice });
  assert.equal(mine.length, 1);
  assert.ok(mine[0].address.equals(chans[0].address));
  assert.equal(mine[0].deposited, 1_000n);
  assert.equal(mine[0].available, 750n);
  assert.ok(mine[0].block.equals(block));
  // The same memcmp layout the RPC path sends: block at 8, owner at 8 + 32.
  assert.deepEqual(seen[1], { ns: "channel", filters: [{ memcmp: { offset: 40, bytes: alice.toBase58() } }] });
  // A source returning another type's bytes is refused by the discriminator check, never mis-decoded.
  const wrong: AccountSource = { all: async () => [{ publicKey: key(), data: Buffer.alloc(300), slot: 1 }] };
  await assert.rejects(createCuspClient({ connection: offlineConnection(), accounts: wrong }).listChannels(), /discriminator/);
});

test("without a source, list calls use getProgramAccounts, which forbidGetProgramAccounts turns into an error", async () => {
  const client = createCuspClient({ connection: offlineConnection() });
  await assert.rejects(client.listModels(), /getProgramAccounts is disabled/);
});
