import assert from "node:assert/strict";
import { test } from "node:test";

import { Keypair, type BlockView, type ListingView, type ModelView, type ProviderView } from "@cusp/sdk";

import { microToUsd, quoteJson, quoteListings, type MarketSnapshot } from "../src/quote";

const pk = () => Keypair.generate().publicKey;
const NOW = 1_800_000_000;

function market() {
  const model = { address: pk(), modelId: "m/8b", verified: true } as ModelView;
  const other = { address: pk(), modelId: "m/70b", verified: true } as ModelView;
  const provA = { address: pk(), name: "A", scoreBps: 9_000 } as ProviderView;
  const provB = { address: pk(), name: "B", scoreBps: 9_800 } as ProviderView;
  const block = (o: Partial<BlockView>) =>
    ({ address: pk(), model: model.address, provider: provA.address, state: "cleared", windowStart: NOW - 100, windowEnd: NOW + 1_000, channelDisputeSecs: 600, ...o }) as BlockView;
  const listing = (b: BlockView, price: bigint, remaining: bigint) => ({ address: pk(), block: b.address, seller: pk(), price, remaining }) as ListingView;

  const live = block({});
  const liveB = block({ provider: provB.address });
  const notYet = block({ windowStart: NOW + 10 });
  const ended = block({ windowEnd: NOW });
  const bidding = block({ state: "bidding" as BlockView["state"] });
  const otherModel = block({ model: other.address });

  const m: MarketSnapshot = {
    now: NOW,
    models: [model, other],
    providers: [provA, provB],
    blocks: [live, liveB, notYet, ended, bidding, otherModel],
    listings: [
      listing(live, 330_000n, 150_000_000n),
      listing(liveB, 330_000n, 50_000_000n), // same price, better score: preferred
      listing(live, 400_000n, 1_000n), // small and dear
      listing(notYet, 100_000n, 1_000_000n), // cheaper but the window has not opened
      listing(ended, 100_000n, 1_000_000n), // window over
      listing(bidding, 100_000n, 1_000_000n), // not cleared
      listing(otherModel, 100_000n, 1_000_000n), // another model
      listing(live, 1n, 0n), // sold out
    ],
  };
  return { m, live, liveB, provB };
}

test("picks the cheapest live listing that fills the request, breaking price ties by CUSP Score", () => {
  const { m, liveB, provB } = market();
  const r = quoteListings(m, { modelId: "m/8b", tokens: 2_000n });
  assert.ok(r.ok);
  assert.equal(r.quote.block, liveB.address.toBase58());
  assert.equal(r.quote.provider, provB.address.toBase58());
  assert.equal(r.quote.pricePerM, 330_000n);
  assert.equal(r.quote.qty, 2_000n);
  // ceil(2,000 * 330,000 / 1e6) = 660 micro-USDC
  assert.equal(r.quote.cost, 660n);
  // Only listings on live, cleared blocks of this model with claims left are considered.
  assert.equal(r.alternatives.length, 2);
});

test("cost rounds up like the program (value_ceil)", () => {
  const { m } = market();
  const r = quoteListings(m, { modelId: "m/8b", tokens: 1n });
  assert.ok(r.ok);
  assert.equal(r.quote.cost, 1n); // 330,000 / 1e6 = 0.33, rounded up
});

test("a request larger than any single listing is refused with the reason, alternatives listed", () => {
  const { m } = market();
  const r = quoteListings(m, { modelId: "m/8b", tokens: 200_000_000n });
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /no single listing has 200000000 tokens/);
  assert.equal(r.alternatives.length, 3);
});

test("price limit and score floor are honored", () => {
  const { m } = market();
  const cheap = quoteListings(m, { modelId: "m/8b", tokens: 1_000n, maxPricePerM: 300_000n });
  assert.equal(cheap.ok, false);
  assert.match((cheap as { reason: string }).reason, /above the price limit/);
  const strict = quoteListings(m, { modelId: "m/8b", tokens: 60_000_000n, minScoreBps: 9_500 });
  // Provider B passes the floor but its listing is too small; A's listing is big enough but below the floor.
  assert.equal(strict.ok, false);
});

test("unknown model and non-positive tokens are refused", () => {
  const { m } = market();
  assert.equal(quoteListings(m, { modelId: "nope", tokens: 1n }).ok, false);
  assert.equal(quoteListings(m, { modelId: "m/8b", tokens: 0n }).ok, false);
});

test("quoteJson is JSON-safe and carries dollar strings", () => {
  const { m } = market();
  const r = quoteListings(m, { modelId: "m/8b", tokens: 2_000n });
  assert.ok(r.ok);
  const j = JSON.parse(JSON.stringify(quoteJson(r.quote)));
  assert.equal(j.cost, "660");
  assert.equal(j.costUsd, "0.000660");
  assert.equal(j.priceUsdPerMillionTokens, "0.330000");
  assert.equal(microToUsd(-1_500_000n), "-1.500000");
});
