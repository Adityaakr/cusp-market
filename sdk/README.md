# @cusp/sdk

The TypeScript client for CUSP, the forward market for inference on Solana. It covers the `cusp` program (every
instruction and account) and the CUSP gateway (OpenAI-compatible redemption with signed receipts and vouchers).

Clusters: localnet is the default. `clusterConfig("localnet")` points at the local validator, where the stack mints
its own test USDC; `clusterConfig("mainnet-beta")` carries mainnet USDC (`MAINNET_USDC_MINT`). The program id is an
option of `createCuspClient`, because mainnet gets its own id in the launch key ceremony
([docs/mainnet-readiness.md](../docs/mainnet-readiness.md)). Nothing has been deployed to mainnet yet.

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
import { Connection, clusterConfig, createCuspClient, formatPricePerM, keypairWallet } from "@cusp/sdk";

const cluster = clusterConfig("localnet");               // or clusterConfig("mainnet-beta", myRpcUrl)
const connection = new Connection(cluster.rpcUrl, "confirmed");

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

`createCuspClient({ connection, wallet?, programId?, commitment? })` returns a `CuspClient`. `programId` defaults to
`CUSP_PROGRAM_ID`, the localnet id. The interface is
stable: later versions add members but do not rename or remove these. Methods throw `CuspTxError` when a
transaction fails. Its `code` is the program error name (for example `RevealClosed`, `Paused`, `VoucherNotNewer`)
and `logs` holds the program logs. While the protocol is paused (`getConfig().paused`, which lapses on its own at
`pauseExpiresAt`), calls that open positions or move a market forward fail with `Paused`; withdrawals, refunds,
cancels and closes keep working, and so does settling a channel whose close is pending. During an emergency freeze
(`getConfig().frozen`) everything fails with `Frozen`, exits included, for at most 72 hours. Halts stop block clocks:
use `blockTime(block)` and `blockPhase(block)` for a block's deadlines rather than the chain clock.

Properties: `programId`, `connection`, `walletKey` (`PublicKey.default` when read-only), `pdas` (address
derivation, see `src/pda.ts`).

### Reads

| Method | Returns |
|---|---|
| `chainTime()` | the validator clock, unix seconds |
| `getConfig()` | protocol parameters, roles (admin, pending admin, guardian, attestor, fee recipient, emergency), `paused` and `frozen` as of now, halt totals, treasury, developer fees owed and counters (`ConfigView`) |
| `programUpgradeAuthority()` | the program's upgrade authority, or `null` if it is immutable. After launch this should be the governance multisig |
| `getModel(modelIdOrAddress)`, `listModels()` | registry entries with reference weights hash, developer route, `verified` and developer fees owed (`ModelView`) |
| `getProvider(authorityOrAddress)`, `listProviders()` | bond, `earned`, receipt keys, manifest hash, delivery record, Score inputs and `score` breakdown (`ProviderView`) |
| `getBlock(block)`, `listBlocks({ provider?, model?, state? })` | an offered block, the parameters it was listed under, and its full accounting (`BlockView`) |
| `blockPhase(block, now?)` | `commit`, `reveal`, `clearing`, `delivery`, `grace`, `settling`, `settled` or `cancelled`, on the block's clock |
| `blockTime(block, now?)` | the block's clock: chain time less the protocol halts since it was listed, capped at its `maxClockStopSecs` |
| `eventsOf(signature)`, `decodeEvents(tx)` | the CUSP events a transaction emitted, decoded from its event self-CPIs (`{ name, data }`); events are not in the logs |
| `getBook(block)` | revealed bids and their allocations after clearing |
| `getBid(block, bidder)` | one bidder's commitment, deposit and reveal state |
| `getChannel(block, owner)`, `getChannelAt(channel)`, `listChannels({ owner?, block?, signer? })` | payment channels: deposited, settled, pending (managed mode), missed, available, signer policy, rent payer |
| `getListing(listing)`, `listListings({ block?, seller? })` | resale board orders |
| `getCurve()` | the CUSP Curve: clearing and resale prices by model and delivery month, volume weighted |
| `usdcBalance(owner)`, `claimBalance(owner, block)` | token balances in base units |

All view types are in `src/types.ts`. Every field is a plain value: `bigint` for amounts, `number` for times and
bps, `PublicKey` for addresses.

### Writes, by role

Providers:

| Method | What it does |
|---|---|
| `registerProvider({ name, manifestHash, receiptSigners, statementSigner?, bond })` | join permissionlessly by posting a USDC bond (at least `minProviderBond`). `receiptSigners` (up to 8) are the keys the provider nodes sign receipts with. Endpoints are not on chain: build a manifest with `buildManifest`, register `manifestHash(manifest)`, and post the manifest to each gateway (`POST /cusp/manifests`), which uses it only while it matches the chain |
| `topUpBond(amount)`, `withdrawBond(amount)` | move free bond. Sale proceeds are credited here too (`earned`), so this is also how a provider is paid. Bond locked behind live blocks cannot be withdrawn |
| `updateProvider({ name?, manifestHash?, receiptSigners?, statementSigner? })` | rotate keys or move endpoints (register the new manifest's hash, then post the manifest) |
| `listBlock({ model, quantity, reservePrice, minTpm, deliveryMonth, commitEnd, revealEnd, windowStart, windowEnd })` | offer a block. Locks `bondBps` of the reserve value from the free bond. `minTpm` must cover the quantity over the window at `minTpmCoverageBps` (`minTpmFor` gives the floor). Returns `{ block, blockId, claimMint }` |

Buyers:

| Method | What it does |
|---|---|
| `commitBid({ block, price, qty, deposit?, bidder? })` | sealed bid (also creates the bidder's claim account; pass a `bidder` keypair to pay rent for another user, who gets it back): publishes only a sha256 commitment and a USDC deposit (default: price times qty, so the bid is fully funded, and at least `minBidDeposit`). Returns `{ sealed }`. **Store `sealed`**, because its salt is needed to reveal |
| `revealBid(sealed)` | reveal during the reveal phase. A late reveal fails with `RevealClosed` and the deposit is refunded in full at settlement |
| `settleBid(block, bidder)` | after clearing (anyone can call): mints the claim tokens won and refunds the rest of the deposit |
| `openChannel({ block, amount, signer, policy?, owner? })` | move claims into a payment channel. `signer` is the key that signs vouchers, typically an agent's session key, so the wallet signs only once. `policy` sets an hourly cap, a key expiry and the mode (`selfCustody`, or `managed` for a key a service holds: each settlement then waits 24 hours and the guardian can cancel it). Pass an `owner` keypair to sponsor another user's channel rent |
| `setSigner({ block, signer, policy? })`, `revokeSigner(block)` | replace or revoke the voucher key at once (revoking works during a pause) |
| `fundChannel({ block, amount })` | add claims to an open channel |
| `requestCloseChannel(block)`, `closeChannel(block, owner?)` | close a channel. Before the block settles, the owner requests first and closes after the dispute period: unserved claims go back to the owner to resell or reuse. Once the block is settled, anyone can close any channel (pass `owner`), unserved claims are burned as expired and the rent goes back to the owner. Claims reported missed are burned either way, because they became a refund |
| `claimRefund(block, owner?)` | after settlement: the channel owner's share of refunds and the penalty for missed delivery. Anyone can crank it; it only pays the owner |
| `listResale({ block, qty, price })`, `cancelResale(listing)` | sell unused claims on the resale board. After the block settles anyone can close a leftover listing; its claims are burned (or returned while escrow is held for expired claims) and the rent goes to whoever paid it |
| `redeemExpired(block, tokens)` | after settlement, when the provider's attested availability was below 100%: burn expired claims for a pro-rata share of the escrow held for them, within `expiryClaimSecs` |
| `buyResale({ listing, qty, maxPrice })` | buy claims. `maxPrice` bounds the price you pay. The seller pays the 1% resale fee |

Anyone (keepers, the gateway, the app):

| Method | What it does |
|---|---|
| `clearAuction(block)` | after the reveal phase: uniform-price clearing. Credits the provider the 30% advance less the 5% fee (which accrues in the block's escrow) and resizes the bond lock to 35% of proceeds (recording any `bondShortfall`) |
| `cancelBlock(block)` | the provider can withdraw a block before any bid is committed; anyone can cancel a block not cleared within `clearGraceSecs` after the reveal phase. Deposits come back through `settleBid`. Clearing with no valid bids cancels the block by itself |
| `settleBatch(vouchers)` | relay buyer-signed vouchers with `settle_batch`: grouped by block, one ed25519 instruction per batch, two per legacy transaction. A voucher that can no longer settle is skipped on chain (`VoucherSkipped`) rather than failing the others |
| `settleVouchers(vouchers)` | the same with one `settle_channel` per voucher, two per transaction; a stale voucher fails its transaction |
| `finalizeSettlement(block, owner)` | apply a managed-mode settlement once its 24-hour lock is over |
| `settleBlock(block)` | after the window and grace period: refunds missed tokens at the clearing price, slashes the penalty from the bond, expires unused claims and credits their escrow to the provider in proportion to its attested availability (the rest is held for the holders) |
| `sweepFees(block)` | move a block's accrued fees to the treasury and roll its counters up to the model and config. Trades never write those shared accounts, so this is what keeps them current |
| `claimDevFees(model)` | pay a model's accrued developer fees to its developer's USDC account |
| `closeBlock(block)` | once a block is settled or cancelled and every bid, channel, listing and refund is done: sweeps if needed, then closes it, returning the rent to the provider. While expired claims can still be redeemed it waits until they are or `expiryClaimSecs` has passed |

Governance (the config's `admin`, a Squads vault on mainnet; the `guardian`; the `emergency` key; the program's upgrade authority):

| Method | What it does |
|---|---|
| `initConfig({ usdcMint, admin, roles, params })` | one-time setup. Only the program's upgrade authority can sign it, so nobody can front-run the deployment; `admin` can be any key, such as the multisig vault. `roles` names the guardian, attestor, fee recipient and emergency key. On mainnet the mint must be mainnet USDC. `defaultConfigParams()` gives the defaults: the product doc's fees and advance, and a 35% bond with a 10-point margin and a 1.5x throughput floor (provisional until decision K8) |
| `updateConfig(params)` | change parameters. Fees are capped at 20% and durations at 90 days, and the program refuses parameters under which a full default would pay the provider; live blocks keep the parameters they were listed with |
| `setRole(role, key)` | the admin assigns the guardian, attestor, fee recipient or emergency key |
| `proposeAdmin(newAdmin)`, `acceptAdmin()` | two-step admin handover: the new admin must sign to accept. `proposeAdmin(PublicKey.default)` cancels |
| `setPaused(paused)` | the guardian starts a 72-hour pause when none is in force (it cannot extend it); the admin can pause or renew; the admin or the emergency key unpauses |
| `freeze()`, `unfreeze()`, `removeRole(role)` | emergency key: freeze everything, exits included, for 72 hours (no renewal while it holds; the admin can also lift it), and remove the guardian or attestor |
| `cancelSettlement(block, owner)` | guardian or admin: cancel a managed-mode settlement during its lock |
| `withdrawTreasury(amount)` | send protocol fees to the fee recipient's USDC account. Developer fees still owed stay in the treasury |
| `verifyModel(model, verified)` | confirm a model's developer route. Only verified models pay the developer share, so squatting a model id earns nothing |

The verification service (the config's `attestor`):

| Method | What it does |
|---|---|
| `reportMiss({ block, channel, tokens, evidence })` | record tokens a provider failed to serve on a channel, with a hash of the evidence log |
| `attestProvider({ provider, latencyMsSum, latencySamples, latencyMsMax, probesOk, probesTotal, spotPassed, spotFailed, evidence })` | add uptime, latency and spot-check results to the provider's on-chain record. The program recomputes `score_bps` |
| `attestAvailability({ block, availabilityBps, evidence })` | record the provider's availability over the block's window; it sets the share of expired claims' escrow the provider receives |

Model registry (model developer funding route, a working local feature):

| Method | What it does |
|---|---|
| `registerModel({ modelId, weightsHash, developer, devShareBps })` | open registration of a model id with its reference weights hash and a developer payout address. Once governance verifies the route, `devShareBps` (at most `maxDevShareBps`) of every primary and resale fee on the model accrues to the developer, paid by `claimDevFees` |
| `updateModel({ modelId, newDeveloper, devShareBps })` | the developer moves the route or changes the share. Moving the route clears `verified` until governance checks the new address |

## Block lifecycle

```
listBlock ─▶ commit ─▶ reveal ─▶ clearing ─▶ delivery ──────────────▶ grace ─▶ settling ─▶ settled ──────────▶ closed
             commitBid  revealBid  clearAuction  settleBid, channels,     final vouchers  settleBlock  claimRefund,      closeBlock
                                   (or cancel)   vouchers, resale, misses and misses                   close channels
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

1. Checks the receipt: the signature by one of the provider's registered `receiptSigners`, the model, the reference
   `weightsHash` from the registry, the request hash, and the response hash against the text it received.
2. Checks the tokens billed: the gateway bills the lower of its own count (the model's tokenizer) and the
   provider's signed count, so the increase in `owed` must equal `cusp.metering.billed` and never exceed the
   receipt's `totalTokens`.
3. Only then signs a voucher for the new cumulative total and delivers it to the gateway.

The gateway settles the latest voucher per channel on chain with `settle_batch`. Credit is one request deep: the
gateway will not serve a channel whose earlier usage is not yet covered by a voucher, and serves one request at a
time per channel. Calls on one session are queued and sent one at a time. Streaming is not supported yet.

**Restarts.** A new session with the same key resumes on its own: before using a channel it has not seen, it reads
back the latest voucher the gateway holds for it (`GET /cusp/voucher`, signed) and adopts it only if its own key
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
- Voucher: `{ channel, cumulative, expiresAt?, signature }`. The signature is ed25519 over the Solana Foundation
  payment-channel message, 50 bytes: `[0x56, 0x01] || channel (32 bytes) || cumulative (u64 LE) || expiresAt (i64 LE,
  unix seconds, 0 = never)`, by the channel's `signer`. An absent `expiresAt` means 0. Deliver vouchers with
  `POST /cusp/vouchers {"vouchers":[...]}`.
- Provider manifest: `{ version: 1, provider, name, endpoints, receiptSigners, statementSigner }`; the chain stores
  sha256 of its canonical JSON (`manifestHash`). Gateways accept it at `POST /cusp/manifests` only when it matches.
- Receipt: `{ receipt, signature }`. The signature is ed25519 over `"CUSP-RECEIPT\n" + canonicalJson(receipt)`
  (sorted keys), by one of the provider's `receiptSigners`. `receipt` holds the provider, signer, block and channel
  (always null: the gateway forwards neither to providers, so a buyer's request and a verifier's probe look alike), model,
  `weightsHash`, `requestHash` (sha256 of the canonical JSON of model, messages, max_tokens, temperature, seed),
  `responseHash` (sha256 of the text), the token counts, latency, a timestamp and a nonce.
- Sealed bid commitment: `sha256("CUSP-BID" || block || bidder || price (u64 LE) || qty (u64 LE) || salt (32 bytes))`.

Other gateway routes: `GET /v1/models` (with providers, Score and blocks per model under `cusp`),
`GET /cusp/market` (one snapshot of config, models, providers, blocks with phases, listings and the Curve),
`GET /cusp/status` (totals and alerts, such as a voucher that can no longer settle), `GET /cusp/receipts?channel=`,
`GET /cusp/voucher?channel=` (signed; the latest voucher held and any usage it does not cover), and on localnet only
`POST /cusp/settle` and `POST /cusp/attest` (run a settlement or attestation round now). The `/v1/` prefix on the
model and chat routes is the OpenAI API's path, kept so OpenAI clients work unchanged.

## Real-money floors

`defaultConfigParams` uses 72 h dispute and grace windows, a 1,000 USDC minimum provider bond and a 5 USDC minimum
bid deposit. With 1 h windows, a settlement that runs late lets a buyer close a channel and take back claims they
were already served. `realMoneyViolations(config)` lists every parameter under `REAL_MONEY_FLOORS` (48 h windows,
1,000 USDC bond), and `minBidDeposit(block)` gives the smallest sealed-bid deposit a real-money deployment should
take: 5 USDC or 0.5% of the block's reserve value. The gateway refuses to start against a non-loopback RPC whose
config is under the floors, and there refuses models it has no tokenizer for. Local runs override the windows to
compress a month into minutes. Bond and advance shares are not floors here: they are a pending product decision (K8).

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
| Market snapshot | `http://127.0.0.1:18080/cusp/market` |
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
