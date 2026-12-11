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
and `logs` holds the program logs. While the protocol is paused (`getConfig().paused`), calls that open positions or
move a market forward fail with `Paused`; withdrawals, refunds, cancels and closes keep working.

Properties: `programId`, `connection`, `walletKey` (`PublicKey.default` when read-only), `pdas` (address
derivation, see `src/pda.ts`).

### Reads

| Method | Returns |
|---|---|
| `chainTime()` | the validator clock, unix seconds |
| `getConfig()` | protocol parameters, roles (admin, pending admin, guardian, attestor, fee recipient), `paused`, treasury, developer fees owed and counters (`ConfigView`) |
| `programUpgradeAuthority()` | the program's upgrade authority, or `null` if it is immutable. After launch this should be the governance multisig |
| `getModel(modelIdOrAddress)`, `listModels()` | registry entries with reference weights hash, developer route, `verified` and developer fees owed (`ModelView`) |
| `getProvider(authorityOrAddress)`, `listProviders()` | bond, `earned`, delivery record, Score inputs and `score` breakdown (`ProviderView`) |
| `getBlock(block)`, `listBlocks({ provider?, model?, state? })` | an offered block, the parameters it was listed under, and its full accounting (`BlockView`) |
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
| `topUpBond(amount)`, `withdrawBond(amount)` | move free bond. Sale proceeds are credited here too (`earned`), so this is also how a provider is paid. Bond locked behind live blocks cannot be withdrawn |
| `updateProvider({ name?, endpoint?, receiptSigner? })` | rotate the endpoint or receipt key |
| `listBlock({ model, quantity, reservePrice, minTpm, deliveryMonth, commitEnd, revealEnd, windowStart, windowEnd })` | offer a block. Locks `bondBps` of the reserve value from the free bond. Returns `{ block, blockId, claimMint }` |

Buyers:

| Method | What it does |
|---|---|
| `commitBid({ block, price, qty, deposit? })` | sealed bid: publishes only a sha256 commitment and a USDC deposit (default: price times qty, so the bid is fully funded, and at least `minBidDeposit`). Returns `{ sealed }`. **Store `sealed`**, because its salt is needed to reveal |
| `revealBid(sealed)` | reveal during the reveal phase. A late reveal fails with `RevealClosed` and the deposit is refunded in full at settlement |
| `settleBid(block, bidder)` | after clearing (anyone can call): mints the claim tokens won and refunds the rest of the deposit |
| `openChannel({ block, amount, signer })` | move claims into a payment channel. `signer` is the key that signs vouchers, typically an agent's session key, so the wallet signs only once |
| `fundChannel({ block, amount })` | add claims to an open channel |
| `requestCloseChannel(block)`, `closeChannel(block, owner?)` | close a channel. Before the block settles, the owner requests first and closes after the dispute period: unserved claims go back to the owner to resell or reuse. Once the block is settled, anyone can close any channel (pass `owner`), unserved claims are burned as expired and the rent goes back to the owner. Claims reported missed are burned either way, because they became a refund |
| `claimRefund(block, owner?)` | after settlement: the channel owner's share of refunds and the penalty for missed delivery. Anyone can crank it; it only pays the owner |
| `listResale({ block, qty, price })`, `cancelResale(listing)` | sell unused claims on the resale board. After the block settles anyone can close a leftover listing; its claims are burned and the rent goes to the seller |
| `buyResale({ listing, qty, maxPrice })` | buy claims. `maxPrice` bounds the price you pay. The seller pays the 1% resale fee |

Anyone (keepers, the gateway, the app):

| Method | What it does |
|---|---|
| `clearAuction(block)` | after the reveal phase: uniform-price clearing. Credits the provider the 30% advance less the 5% fee and resizes the bond lock to 20% of proceeds (recording any `bondShortfall`) |
| `cancelBlock(block)` | the provider can withdraw a block before any bid is committed; anyone can cancel a block not cleared within `clearGraceSecs` after the reveal phase. Deposits come back through `settleBid`. Clearing with no valid bids cancels the block by itself |
| `settleVouchers(vouchers)` | relay buyer-signed vouchers. Each is verified on chain through the ed25519 precompile, burns the claims it covers and releases escrow to the provider. Two per transaction |
| `settleBlock(block)` | after the window and grace period: refunds missed tokens at the clearing price, slashes the penalty from the bond, expires unused claims and credits their escrow to the provider |
| `claimDevFees(model)` | pay a model's accrued developer fees to its developer's USDC account |
| `closeBlock(block)` | once a block is settled or cancelled and every bid, channel, listing and refund is done: closes it, returning the rent to the provider |

Governance (the config's `admin`, a Squads vault on mainnet; the `guardian`; the program's upgrade authority):

| Method | What it does |
|---|---|
| `initConfig({ usdcMint, admin, params })` | one-time setup. Only the program's upgrade authority can sign it, so nobody can front-run the deployment; `admin` can be any key, such as the multisig vault. On mainnet the mint must be mainnet USDC. `defaultConfigParams({ guardian, attestor, feeRecipient })` gives the product doc's numbers |
| `updateConfig(params)` | change parameters and roles. Fees are capped at 20% and durations at 90 days; live blocks keep the parameters they were listed with |
| `proposeAdmin(newAdmin)`, `acceptAdmin()` | two-step admin handover: the new admin must sign to accept. `proposeAdmin(PublicKey.default)` cancels |
| `setPaused(paused)` | the guardian or admin pauses; only the admin unpauses |
| `withdrawTreasury(amount)` | send protocol fees to the fee recipient's USDC account. Developer fees still owed stay in the treasury |
| `verifyModel(model, verified)` | confirm a model's developer route. Only verified models pay the developer share, so squatting a model id earns nothing |

The verification service (the config's `attestor`):

| Method | What it does |
|---|---|
| `reportMiss({ block, channel, tokens, evidence })` | record tokens a provider failed to serve on a channel, with a hash of the evidence log |
| `attestProvider({ provider, latencyMsSum, latencySamples, latencyMsMax, probesOk, probesTotal, spotPassed, spotFailed, evidence })` | add uptime, latency and spot-check results to the provider's on-chain record. The program recomputes `score_bps` |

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

const session = new CuspGatewaySession({
  gatewayUrl: "http://127.0.0.1:18080",   // with or without /v1
  owner: wallet.publicKey,                 // owner of the channels
  signer: signingKeyFromSecret(sessionKeypair.secretKey), // the channel's voucher signer
  verifyWith: createCuspClient({ connection }),           // also check receipts against the chain
});

const openai = new OpenAI({ baseURL: "http://127.0.0.1:18080/v1", apiKey: "cusp", fetch: session.fetch });
const r = await openai.chat.completions.create({ model: "cusp-stub/llama-3.1-8b-instruct", messages: [{ role: "user", content: "hi" }] });

// Or directly, with the receipt and its verification in hand:
const { text, receipt, verification, channel, owed, voucher } = await session.chat({ model, messages });
```

For every response the session:

1. Checks the receipt: the signature by the provider's registered `receiptSigner`, the model, the reference
   `weightsHash` from the registry, the request hash, and the response hash against the text it received.
2. Checks that the tokens the gateway metered equal the receipt's `totalTokens`.
3. Only then signs a voucher for the new cumulative total and delivers it to the gateway.

The gateway settles the latest voucher per channel on chain in batches. Credit is one request deep: the gateway
will not serve a channel whose earlier usage is not yet covered by a voucher. Streaming is not supported yet.

Errors come back as `GatewayError` with `status` and `body`, or as an OpenAI `APIError` when going through the
OpenAI SDK:

| Status | `error.type` | Meaning |
|---|---|---|
| 401 | `cusp_buyer_required` | no `x-cusp-buyer` header |
| 402 | `cusp_no_claims` | no open channel on a live block of this model has enough balance. `error.skipped` says why for each channel |
| 404 | `model_not_found` | the model id is not registered |
| 502 | `cusp_provider_unavailable` | every provider holding the buyer's claims failed. Each failure is recorded as a miss and refunded with a penalty at settlement. `error.misses` lists them |

### Wire protocol

For clients in other languages, see `src/constants.ts` (`HEADERS`), `src/crypto.ts` and `src/receipt.ts`.

- Request headers: `x-cusp-buyer` (base58 owner), `x-cusp-vouchers` (JSON array of the latest vouchers) and
  optionally `x-cusp-channel` (pin one channel).
- Response headers: `x-cusp-receipt` (base64 JSON of the signed receipt), `x-cusp-paid-channel` and
  `x-cusp-owed` (cumulative tokens). The body also carries `cusp: { receipt, channel, owed, provider, stub, misses }`.
- Voucher: `{ channel, cumulative, signature }`. The signature is ed25519 over
  `"CUSP-VOUCHER" || channel (32 bytes) || cumulative (u64 LE)`, by the channel's `signer`. Deliver vouchers
  with `POST /cusp/vouchers {"vouchers":[...]}`.
- Receipt: `{ receipt, signature }`. The signature is ed25519 over `"CUSP-RECEIPT\n" + canonicalJson(receipt)`
  (sorted keys), by the provider's `receiptSigner`. `receipt` holds the provider, signer, block, channel, model,
  `weightsHash`, `requestHash` (sha256 of the canonical JSON of model, messages, max_tokens, temperature, seed),
  `responseHash` (sha256 of the text), the token counts, latency, a timestamp and a nonce.
- Sealed bid commitment: `sha256("CUSP-BID" || block || bidder || price (u64 LE) || qty (u64 LE) || salt (32 bytes))`.

Other gateway routes: `GET /v1/models` (with providers, Score and blocks per model under `cusp`),
`GET /cusp/market` (one snapshot of config, models, providers, blocks with phases, listings and the Curve),
`GET /cusp/status`, `GET /cusp/receipts?channel=`, and on localnet only `POST /cusp/settle` and `POST /cusp/attest`
(run a settlement or attestation round now). The `/v1/` prefix
on the model and chat routes is the OpenAI API's path, kept so OpenAI clients work unchanged.

## CUSP Score

`ProviderView.score` is `scoreBreakdown(inputs)`, which matches the program's `score_bps` exactly:

| Component | Weight | Input on chain |
|---|---|---|
| Delivery | 50% | tokens delivered / (delivered + missed). Expired claims the buyer never used do not count against the provider |
| Uptime | 20% | probes ok / probes total |
| Spot checks | 20% | passed / (passed + failed), against reference outputs |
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
