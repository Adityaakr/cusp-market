# @cusp/sdk

The TypeScript client for CUSP, the forward market for inference on Solana. It covers the `cusp` program (every
instruction and account) and the CUSP gateway (OpenAI-compatible redemption with signed receipts and vouchers).

Status: local only. The program runs on a local validator with a local test USDC mint and a program id whose key is
committed for local use. Nothing here points at devnet or mainnet.

- `CuspClient`: the stable interface the app and services build on. Reads return plain view objects; writes send
  one transaction and return its signature.
- `CuspGatewaySession`: the buyer's side of the gateway. It verifies each provider-signed receipt and pays with
  cumulative vouchers. It also works as the `fetch` of the OpenAI SDK.
- Helpers for units, sealed-bid commitments, vouchers, receipts, PDAs and the CUSP Score.

## Install

Inside this repository:

```json
{ "dependencies": { "@cusp/sdk": "file:../sdk" } }
```

The package ships TypeScript source (`"exports": { ".": "./src/index.ts", "./node": "./src/node.ts" }`). Use a
bundler-style resolver: Next.js with `transpilePackages: ["@cusp/sdk"]`, Vite, or `tsx` in Node. `@cusp/sdk` is
isomorphic (browser and Node). `@cusp/sdk/node` adds Node-only helpers for keypair files and local test funds.

The package re-exports `Connection`, `Keypair`, `PublicKey` and `LAMPORTS_PER_SOL` from `@solana/web3.js`, so an app
can use the same copy the SDK uses.

## Units

| Quantity | Type | Unit |
|---|---|---|
| USDC amounts | `bigint` | micro-USDC (6 decimals). `usdc("49.005")` is `49_005_000n` |
| Inference tokens and claims | `bigint` | one claim base unit is one inference token. Claim mints have 6 decimals, so a wallet shows 1.0 claim per 1M tokens |
| Prices | `bigint` | micro-USDC per 1M tokens. `pricePerM("0.30")` is `300_000n` |
| Fees and shares | `number` | basis points (`500` is 5%) |
| Times | `number` | unix seconds on the chain clock (`client.chainTime()`), not the wall clock |
| Delivery month | `number` | `YYYYMM`, e.g. `202701` |

Formatting: `formatUsdc`, `formatPricePerM`, `formatTokens`, `formatDeliveryMonth`. Math that matches the program
exactly: `valueFloor/valueCeil(tokens, price)` and `bpsFloor/bpsCeil(amount, bps)`. Amounts owed round up and
payouts round down.

## Quick start

```ts
import { Connection, createCuspClient, formatPricePerM, keypairWallet } from "@cusp/sdk";

const connection = new Connection("http://127.0.0.1:18899", "confirmed");

// Read-only: no wallet needed.
const cusp = createCuspClient({ connection });
for (const b of await cusp.listBlocks()) {
  console.log(b.address.toBase58(), await cusp.blockPhase(b), formatPricePerM(b.clearingPrice));
}

// Writing: any object with publicKey, signTransaction and signAllTransactions. Solana wallet adapters fit
// as they are; in Node use keypairWallet(Keypair).
const buyer = createCuspClient({ connection, wallet: walletAdapter });
```

To get a running market with data in it, start the local stack (see [Local stack](#local-stack)).

## CuspClient

`createCuspClient({ connection, wallet?, programId?, commitment? })` returns a `CuspClient`. The interface is
stable: later versions add members but do not rename or remove these. Methods throw `CuspTxError` when a
transaction fails. Its `code` is the program error name (for example `RevealClosed`, `InsufficientBond`,
`VoucherNotNewer`) and `logs` holds the program logs.

Properties: `programId`, `connection`, `walletKey` (`PublicKey.default` when read-only), `pdas` (address
derivation, see `src/pda.ts`).

### Reads

| Method | Returns |
|---|---|
| `chainTime()` | the validator clock, unix seconds |
| `getConfig()` | protocol parameters, treasury, attestor and counters (`ConfigView`) |
| `getModel(modelIdOrAddress)`, `listModels()` | registry entries with reference weights hash and developer route (`ModelView`) |
| `getProvider(authorityOrAddress)`, `listProviders()` | bond, delivery record, Score inputs and `score` breakdown (`ProviderView`) |
| `getBlock(block)`, `listBlocks({ provider?, model?, state? })` | an offered block and its full accounting (`BlockView`) |
| `blockPhase(block, now?)` | `commit`, `reveal`, `clearing`, `delivery`, `grace`, `settling`, `settled` or `cancelled` |
| `getBook(block)` | revealed bids and their allocations after clearing |
| `getBid(block, bidder)` | one bidder's commitment, deposit and reveal state |
| `getChannel(block, owner)`, `getChannelAt(channel)`, `listChannels({ owner?, block?, signer? })` | payment channels: deposited, settled, missed, available |
| `getListing(listing)`, `listListings({ block?, seller? })` | resale board orders |
| `getCurve()` | the CUSP Curve: clearing and resale prices by model and delivery month, volume weighted |
| `usdcBalance(owner)`, `claimBalance(owner, block)` | token balances in base units |

All view types are in `src/types.ts`. Every field is a plain value: `bigint` for amounts, `number` for times and
bps, `PublicKey` for addresses.

### Writes, by role

Providers:

| Method | What it does |
|---|---|
| `registerProvider({ name, endpoint, receiptSigner, bond })` | join permissionlessly by posting a USDC bond (at least `minProviderBond`). `receiptSigner` is the key the provider node signs receipts with |
| `topUpBond(amount)`, `withdrawBond(amount)` | move free bond. Bond locked behind live blocks cannot be withdrawn |
| `updateProvider({ name?, endpoint?, receiptSigner? })` | rotate the endpoint or receipt key |
| `listBlock({ model, quantity, reservePrice, minTpm, deliveryMonth, commitEnd, revealEnd, windowStart, windowEnd })` | offer a block. Locks `bondBps` of the reserve value from the free bond. Returns `{ block, blockId, claimMint }` |

Buyers:

| Method | What it does |
|---|---|
| `commitBid({ block, price, qty, deposit? })` | sealed bid: publishes only a sha256 commitment and a USDC deposit (default: price times qty, so the bid is fully funded). Returns `{ sealed }`. **Store `sealed`**, because its salt is needed to reveal |
| `revealBid(sealed)` | reveal during the reveal phase. A late reveal fails with `RevealClosed` and the deposit is refunded in full at settlement |
| `settleBid(block, bidder)` | after clearing (anyone can call): mints the claim tokens won and refunds the rest of the deposit |
| `openChannel({ block, amount, signer })` | move claims into a payment channel. `signer` is the key that signs vouchers, typically an agent's session key, so the wallet signs only once |
| `fundChannel({ block, amount })` | add claims to an open channel |
| `requestCloseChannel(block)`, `closeChannel(block)` | close a channel. Before the block settles, request first and close after the dispute period: unserved claims go back to the owner to resell or reuse. Once the block is settled, closing needs no request and unserved claims are burned as expired. Claims reported missed are burned either way, because they became a refund (claim it first) |
| `claimRefund(block)` | after settlement: the channel owner's share of refunds and the penalty for missed delivery |
| `listResale({ block, qty, price })`, `cancelResale(listing)` | sell unused claims on the resale board |
| `buyResale({ listing, qty, maxPrice })` | buy claims. The seller pays the 1% resale fee, which is split with the model developer |

Anyone (keepers, the gateway, the app):

| Method | What it does |
|---|---|
| `clearAuction(block)` | after the reveal phase: uniform-price clearing. Pays the provider the 30% advance less the 5% fee and resizes the bond lock to 20% of proceeds |
| `cancelBlock(block)` | the provider can withdraw a block before any bid is committed; anyone can cancel a block not cleared within `clearGraceSecs` after the reveal phase. Deposits come back through `settleBid`. Clearing with no valid bids cancels the block by itself |
| `settleVouchers(vouchers)` | relay buyer-signed vouchers. Each is verified on chain through the ed25519 precompile, burns the claims it covers and releases escrow to the provider. Two per transaction |
| `settleBlock(block)` | after the window and grace period: refunds missed tokens at the clearing price, slashes the penalty from the bond, expires unused claims and pays their escrow to the provider |

Protocol admin and the verification service (the config's `attestor`):

| Method | What it does |
|---|---|
| `initConfig(usdcMint, params)`, `updateConfig(params, newAdmin?)`, `withdrawTreasury(amount, to)` | protocol setup. `defaultConfigParams(attestor)` gives the product doc's numbers |
| `reportMiss({ block, channel, tokens, evidence })` | record tokens a provider failed to serve on a channel, with a hash of the evidence log |
| `attestProvider({ provider, latencyMsSum, latencySamples, latencyMsMax, probesOk, probesTotal, spotPassed, spotFailed, evidence })` | add uptime, latency and spot-check results to the provider's on-chain record. The program recomputes `score_bps` |

Model registry (model developer funding route, a working local feature):

| Method | What it does |
|---|---|
| `registerModel({ modelId, weightsHash, developer, devShareBps })` | open registration of a model id with its reference weights hash and a developer payout address. `devShareBps` (at most `maxDevShareBps`) of every primary and resale fee on the model goes to the developer's USDC account |
| `updateModel({ modelId, newDeveloper, devShareBps })` | the developer moves the route or changes the share |

## Block lifecycle

```
listBlock ─▶ commit ─▶ reveal ─▶ clearing ─▶ delivery ──────────────▶ grace ─▶ settling ─▶ settled
             commitBid  revealBid  clearAuction  settleBid, channels,     final vouchers  settleBlock  claimRefund
                                   (or cancel)   vouchers, resale, misses and misses
```

`blockPhase` derives the phase from the block's state and the chain clock. For countdowns in a UI, use
`chainTime()` and the block's `commitEnd`, `revealEnd`, `windowStart` and `windowEnd`.

## Gateway sessions

The gateway is OpenAI-compatible. A buyer holds claims in a channel. Every response carries a receipt signed by the
provider that served it, and the buyer pays for each response with a voucher for the channel's cumulative usage.

```ts
import OpenAI from "openai";
import { createCuspClient, CuspGatewaySession, signingKeyFromSecret } from "@cusp/sdk";

import { FileVoucherStore } from "@cusp/sdk/node";

const session = new CuspGatewaySession({
  gatewayUrl: "http://127.0.0.1:18080",   // with or without /v1
  owner: wallet.publicKey,                 // owner of the channels
  signer: signingKeyFromSecret(sessionKeypair.secretKey), // the channel's voucher signer; it also signs each request
  verifyWith: createCuspClient({ connection }),           // also check receipts against the chain
  store: new FileVoucherStore(".cusp/session.json"),      // optional: resume after a crash mid-request
});

const openai = new OpenAI({ baseURL: "http://127.0.0.1:18080/v1", apiKey: "cusp", fetch: session.fetch });
const r = await openai.chat.completions.create({ model: "cusp-stub/llama-3.1-8b-instruct", messages: [{ role: "user", content: "hi" }] });

// Or directly, with the receipt and its verification in hand:
const { text, receipt, verification, channel, owed, voucher } = await session.chat({ model, messages });
```

Every request is signed with the session key (`x-cusp-auth`, see the wire protocol below). The gateway spends only
from the owner's channels whose voucher signer is that key; the `x-cusp-buyer` header alone authorises nothing.

For every response the session:

1. Checks the receipt: the signature by the provider's registered `receiptSigner`, the model, the reference
   `weightsHash` from the registry, the request hash, and the response hash against the text it received.
2. Checks the tokens billed: the gateway bills the lower of its own count (the model's tokenizer) and the
   provider's signed count, so the increase in `owed` must equal `cusp.metering.billed` and never exceed the
   receipt's `totalTokens`.
3. Only then signs a voucher for the new cumulative total and delivers it to the gateway.

The gateway settles the latest voucher per channel on chain in batches. Credit is one request deep: the gateway
will not serve a channel whose earlier usage is not yet covered by a voucher, and serves one request at a time per
channel. Calls on one session are queued and sent one at a time. Streaming is not supported yet.

**Restarts.** A new session with the same key resumes on its own: before using a channel it has not seen, it reads
back the latest voucher the gateway holds for it (`GET /cusp/v1/voucher`, signed) and adopts it only if its own key
signed it. With a `store`, the session also records each request before sending it; if it stops after a request
was served but before it signed, it pays on restart for that request only, after checking the provider's receipt,
and refuses any usage it has no record of sending. `session.restore(vouchers)` adopts saved vouchers directly.

**Output verification.** Only the labelled stub models (`cusp-stub/…`) can be checked against a reference output.
Real models get no output check until statistical verification ships: `outputVerification(model)` and
`cusp.verification` say `"not-verified"`, and the spot-check part of their Score is the neutral 50%.

Errors come back as `GatewayError` with `status` and `body`, or as an OpenAI `APIError` when going through the
OpenAI SDK:

| Status | `error.type` | Meaning |
|---|---|---|
| 400 | `invalid_request_error` | the request fails the model's manifest (unsupported parameter, `max_tokens` over the limit, prompt over the context). Refused before routing: no provider sees it, no miss |
| 400 (or the provider's 4xx) | `cusp_provider_rejected` | the provider refused a request the gateway validated. Held for verifier replay, not recorded as a miss |
| 401 | `cusp_auth_required`, `cusp_auth_failed`, `cusp_api_keys_not_issued`, `cusp_buyer_required` | the request is unsigned, the signature is wrong, stale or replayed, the key signs none of the owner's channels, or it sent a bearer key (API keys come with accounts) |
| 402 | `cusp_no_claims` | no open channel on a live block of this model has enough balance. `error.skipped` says why for each channel |
| 404 | `model_not_found` | the model id is not registered |
| 429 | `cusp_channel_busy` | a request is already in flight on the channel; retry after it completes |
| 502 | `cusp_provider_unavailable` | every provider holding the buyer's claims failed. `error.misses` lists each failure with its `kind` and whether it was recorded as a miss |

Only failures that are the provider's fault are misses: unreachable, timed out, 5xx, or 429 while the block is under
its guaranteed throughput. A miss is sized at the prompt plus the smaller of `max_tokens` and the model's median
completion, at most five per channel per hour. The deadline for a non-streamed request is set from `max_tokens` and
the model's declared decode rate, not a fixed 15 s.

### Wire protocol

For clients in other languages, see `src/constants.ts` (`HEADERS`), `src/crypto.ts` and `src/receipt.ts`.

- Request headers: `x-cusp-buyer` (base58 owner), `x-cusp-auth` (request signature), `x-cusp-vouchers` (JSON array
  of the latest vouchers) and optionally `x-cusp-channel` (pin one channel).
- Request signature: `x-cusp-auth: v1 signer=<base58> ts=<unix seconds> nonce=<hex> sig=<hex>`, ed25519 by the
  channel's voucher signer over the lines `"CUSP-REQUEST-V1"`, method, path, owner, pinned channel or `-`, ts, nonce
  and the hex sha256 of the body, joined with `\n` (`signRequest`, `verifyRequestAuth`). The gateway refuses a
  signature more than 120 s from its clock, or a nonce it has seen.
- Response headers: `x-cusp-receipt` (base64 JSON of the signed receipt), `x-cusp-paid-channel` and
  `x-cusp-owed` (cumulative tokens). The body also carries
  `cusp: { receipt, channel, owed, provider, stub, verification, metering: { provider, gateway, billed, flagged }, misses }`.
- Voucher: `{ channel, cumulative, signature }`. The signature is ed25519 over
  `"CUSP-VOUCHER-V1" || channel (32 bytes) || cumulative (u64 LE)`, by the channel's `signer`. Deliver vouchers
  with `POST /cusp/v1/vouchers {"vouchers":[...]}`.
- Receipt: `{ receipt, signature }`. The signature is ed25519 over `"CUSP-RECEIPT-V1\n" + canonicalJson(receipt)`
  (sorted keys), by the provider's `receiptSigner`. `receipt` holds the provider, signer, block and channel (always
  null: the gateway forwards neither to providers, so a buyer's request and a verifier's probe look alike), model,
  `weightsHash`, `requestHash` (sha256 of the canonical JSON of model, messages, max_tokens, temperature, seed),
  `responseHash` (sha256 of the text), the token counts, latency, a timestamp and a nonce.
- Sealed bid commitment: `sha256("CUSP-BID-V1" || block || bidder || price (u64 LE) || qty (u64 LE) || salt (32 bytes))`.

Other gateway routes: `GET /v1/models` (with providers, Score and blocks per model under `cusp`),
`GET /cusp/v1/market` (one snapshot of config, models, providers, blocks with phases, listings and the Curve),
`GET /cusp/v1/status` (totals and alerts, such as a voucher that can no longer settle), `GET /cusp/v1/receipts?channel=`,
`GET /cusp/v1/voucher?channel=` (signed; the latest voucher held and any usage it does not cover),
`POST /cusp/v1/settle` and `POST /cusp/v1/attest`.

## Real-money floors

`defaultConfigParams` uses 72 h dispute and grace windows and a 1,000 USDC minimum provider bond. With 1 h
windows, a settlement that runs late lets a buyer close a channel and take back claims they were already served.
`realMoneyViolations(config)` lists every parameter under `REAL_MONEY_FLOORS` (48 h windows, 1,000 USDC bond), and
`minBidDeposit(block)` gives the smallest sealed-bid deposit a real-money deployment should take: 5 USDC or 0.5% of
the block's reserve value. The gateway refuses to start against a non-loopback RPC whose config is under the
floors, and there refuses models it has no tokenizer for. Local runs override the windows to compress a month into
minutes. Bond and advance shares are not floors here: they are a pending product decision.

## CUSP Score

`ProviderView.score` is `scoreBreakdown(inputs)`, which matches the program's `score_bps` exactly:

| Component | Weight | Input on chain |
|---|---|---|
| Delivery | 50% | tokens delivered / (delivered + missed). Expired claims the buyer never used do not count against the provider |
| Uptime | 20% | probes ok / probes total |
| Spot checks | 20% | passed / (passed + failed), against reference outputs. Only stub models can be checked today; a provider of real models has none, so this part is the neutral 50% and reads "not verified" |
| Latency | 10% | full marks at 500 ms average or less, zero at 5 s or more, linear between |

A component with no observations scores 50%. `rated` is false until any component has data.

## Local stack

`scripts/local-stack.sh` (from the repository root) starts a fresh local validator, deploys the program, seeds a
market and keeps every service running until Ctrl-C:

| What | Where |
|---|---|
| RPC / websocket | `http://127.0.0.1:18899` / `ws://127.0.0.1:18900` |
| Gateway (OpenAI-compatible) | `http://127.0.0.1:18080/v1` |
| Market snapshot | `http://127.0.0.1:18080/cusp/v1/market` |
| Test faucet | `POST http://127.0.0.1:18090/faucet {"owner":"<base58>","usdc":1000,"sol":2}` gives local test SOL and USDC |
| Stack description | `gateway/.local/stack/stack.json`, also at `GET http://127.0.0.1:18090/stack` |

The seeded market has two models (labeled stub models with developer routes), three bonded providers, two live
blocks (one is the product doc's worked example: 1B tokens cleared at $0.30 per 1M), an auction in its commit phase
for two hours, two resale listings, and a demo buyer with an open channel and served requests. `stack.json` lists
every address and the demo buyer's local test key files.

The models are served by a clearly labeled **stub model server**: deterministic text that starts with `[stub]`, not a
language model. Everything else (auction, escrow, claims, vouchers, receipts, misses, slashing, Score, Curve) is the
real program on a local validator.

## Development

```
npm ci
npm run typecheck
npm test
```

`src/idl/` is generated: `protocol/scripts/build.sh` rebuilds the program and copies the IDL and types here.
