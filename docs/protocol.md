# CUSP protocol: local build

This is the working protocol behind CUSP, the forward market for inference on Solana: an Anchor program, an
OpenAI-compatible gateway with a verification service, and a typed TypeScript SDK. It runs end to end on a local
validator. Nothing here is deployed to devnet or mainnet, and no real funds are involved.

## Run it

One command builds what is missing, starts a throwaway validator, deploys the program and runs the whole market
cycle through real services:

```
scripts/e2e.sh
```

It prints each step and a final report (providers, blocks, the CUSP Curve and every balance), checks 17 outcomes,
and exits non-zero if any fails. A run takes about two minutes, most of it waiting on the chain clock for the
compressed auction and delivery window. Add `--build` to rebuild the program first.

The other entry points:

| Command | What it does |
|---|---|
| `protocol/scripts/test.sh` | the program's test suite (LiteSVM, about 35 tests in a few seconds) |
| `protocol/scripts/build.sh` | `anchor build` with the committed program key, then copies the IDL and TS types into `sdk/src/idl/` |
| `scripts/local-stack.sh` | a long-running local market to build apps against: seeded data, gateway, provider nodes, a test faucet. See `sdk/README.md` |
| `(cd sdk && npm test)`, `(cd gateway && npm test)` | TypeScript unit tests |

Prerequisites, all checked by the scripts: the Solana (Agave) CLI with `solana-test-validator` (built with 4.1),
Anchor CLI 1.2 with `cargo-build-sbf` (only to rebuild the program), Rust, and Node.js 22.

Ports: RPC 18899 (websocket 18900), Solana faucet 19900, gateway 18080, test faucet 18090, stub models 18101+,
provider nodes 18201+, validator gossip 19100 and dynamic ports 19101-19400. Each can be moved with an environment
variable (`CUSP_RPC_PORT`, `CUSP_GATEWAY_PORT` and so on, listed at the top of each script). The scripts pass the RPC
URL and keypair to every Solana command and never read or change your Solana CLI config.

## Layout

```
protocol/                      Anchor workspace
  programs/cusp/src/
    lib.rs                     27 instructions
    state.rs                   accounts: Config, ModelEntry, Provider, Block, BidBook, Bid, Channel, Listing
    math.rs                    clearing, fee split, release, settlement split, Score (pure, unit tested)
    voucher.rs                 voucher message and ed25519 precompile check
    instructions/              config, registry, auction, channel, attest, resale, settle
  programs/cusp/tests/         LiteSVM tests: lifecycle, auction, channel, registry, resale_settle
  keys/cusp-program-keypair.json   LOCAL-ONLY program key (see "Program id" below)
  scripts/build.sh, test.sh
sdk/                           @cusp/sdk: CuspClient, CuspGatewaySession, units, crypto, receipts, Score
gateway/
  src/gateway.ts               OpenAI-compatible gateway, settlement relayer, verification service
  src/provider-node.ts         runs in front of any OpenAI-compatible model server, signs receipts
  src/stub-model.ts            the labeled stub model server for local runs
  src/e2e/cycle.ts             the scenario scripts/e2e.sh runs
  src/e2e/stack.ts             the seeded market scripts/local-stack.sh runs
scripts/e2e.sh, local-stack.sh, lib/local-validator.sh
```

## How it maps to the product doc

### Components

| Product doc | Here |
|---|---|
| Vault: escrow of buyer prepayment, the advance and the release (tranches off) | Per-block USDC escrow PDA. `clear_auction` pays the 30% advance; `settle_channel` releases escrow as tokens are delivered; `settle_block` releases the rest. No tranches |
| Auction: primary block sale and payout of slashed bonds | `list_block`, `commit_bid`, `reveal_bid`, `clear_auction`, `settle_bid`, `cancel_block`. Slashed bond pays buyers through `settle_block` and `claim_refund` |
| Settlement gateway: burns claims against signed delivery receipts | `open_channel`, `fund_channel`, `settle_channel` (ed25519 voucher verified on chain, claims burned), `request_close_channel`, `close_channel`; off chain, `gateway/src/gateway.ts` |
| Attestation: delivery records, spot check results and Score | `report_miss` and `attest_provider` write the record on chain; the gateway's verification service produces them |
| Credit: none, parked | Not built |
| Claim token | One SPL mint per block (6 decimals, one base unit per inference token), minted to winners by `settle_bid`, transferable |
| Delivery receipts: signed usage vouchers per channel, claimed on chain in batches | Buyer-signed cumulative vouchers per channel, settled two per transaction; the gateway settles the latest one per channel every few seconds |
| Verification: random spot checks against reference outputs | The verification service sends random prompts to every provider and compares the output with the reference output for the registered weights. Hardware attestation is not built |
| Slashing: missed tokens refunded at the clearing price, plus a penalty from the bond | `settle_block`: refund at the clearing price from escrow (then bond if escrow is short), plus a 50% penalty from the bond |
| CUSP Score: share delivered, uptime, latency, spot check pass rate | Raw inputs on the `Provider` account, plus `score_bps` recomputed on every update (formula below) |
| CUSP Curve: clearing and resale prices by model and delivery month | `getCurve()` in the SDK, built from cleared blocks and resale fills (`AuctionCleared` and `ResaleFilled` events carry the same points) |
| Resale board with a 1% fee | `list_resale`, `buy_resale`, `cancel_resale`. Listings escrow the claims; the seller pays the fee |
| 5% primary fee | Taken at clearing |
| Demo script: register and bond, auction a block, redeem through an agent, resell the remainder, miss a delivery and slash | `scripts/e2e.sh`, which also covers a late reveal, failover, a provider substituting a cheaper model, and refunds |
| Anchor programs, LiteSVM tests and Codama clients | Anchor 1.2 and LiteSVM as planned. The client is a hand-written typed SDK over Anchor's generated IDL and types instead of Codama. A Codama client can still be generated from `sdk/src/idl/cusp.json` |

### The worked example, on chain

`protocol/programs/cusp/tests/lifecycle.rs::worked_example_end_to_end` replays the product doc's example and asserts
every number:

| Step | Doc | On chain |
|---|---|---|
| Block | 1B tokens of Llama 3.1 8B | `list_block`, quantity 1,000,000,000 |
| Clearing | uniform price $0.30 per 1M | A bids $0.32 for 600M, B $0.30 for 500M; both pay $0.30, B is filled 400M |
| Proceeds | $300 | $300 |
| At sale | 30% advance, 5% fee | provider receives $75 ($90 advance less $15 fee: $12 treasury, $3 model developer at a 20% share); $210 stays in escrow |
| Buyer A | buys 600M for $180, uses 450M, resells 150M at $0.33 | after the 1% resale fee A receives $49.005; net cost $130.995, $0.2911 per 1M used |
| Delivery | | 900M delivered, 100M missed |
| Settlement | refund plus penalty | $30 refund from escrow, $15 penalty slashed from the bond (100 to 85), $45 to the buyers who were missed; provider ends with $255 |
| Score | | 7000 after delivery and misses; 8800 once uptime, latency and spot checks are attested |

### The add-ons (Solana Foundation RFS: an open marketplace for AI inference)

| Request | Here |
|---|---|
| Choose, verify and pay providers through one interface | One OpenAI-compatible endpoint. The gateway picks among the providers whose claims the buyer holds (health, then Score, then remaining balance), verifies the receipt, and pays with the buyer's voucher. Existing OpenAI SDK code works by swapping `fetch` for `CuspGatewaySession.fetch` |
| Permissionless provider join | `register_provider` needs only a USDC bond at or above `min_provider_bond`. There is no allowlist |
| Proof of which model served a request | Every response carries a receipt signed by the provider's registered receipt key: model, reference weights hash, request hash, response hash, tokens, latency. The SDK verifies it against the chain. A signature proves who claimed to serve what; spot checks against reference outputs are what catch a provider running other weights (the e2e shows Cirrus doing exactly that and failing every check) |
| Reputation | The CUSP Score inputs and score on the `Provider` account, written only by the attestor and by settlement |
| Payment channels | `Channel` accounts holding claims, cumulative ed25519 vouchers verified through the ed25519 precompile, a dispute period for unilateral close |
| Usage funding open-source model developers | Working local feature. `register_model` records a developer address and `dev_share_bps` (capped by `max_dev_share_bps`); that share of every primary and resale fee on the model goes to the developer's USDC account. The e2e prints the developer's balance |

## Mechanism details

These are the choices made where the product doc does not spell out the rule.

**Units and rounding.** USDC amounts are micro-USDC. One claim base unit is one inference token. Prices are
micro-USDC per 1M tokens. Any amount a participant owes rounds up and any payout rounds down, so the escrow can never
pay out more than it holds.

**Sealed bids.** A bid is `sha256("CUSP-BID-V1" || block || bidder || price || qty || salt)` plus a USDC deposit.
Binding the bidder stops copying someone else's commitment. A reveal must match the commitment, meet the reserve,
fit the deposit and land before `reveal_end`. Bids that are never revealed, or revealed late, get the full deposit
back at `settle_bid`. Up to 32 bids per block.

**Clearing.** Revealed bids rank by price, highest first (ties go to the earlier reveal). The block fills from the top, and every winner
pays the price of the lowest bid that received an allocation. A block that sells less than its quantity still
clears at that price; with no valid bids, clearing cancels it.

**Fee and advance.** At clearing, the advance is 30% of proceeds. The 5% fee is taken out of the advance, so the
provider receives advance minus fee immediately and 70% of proceeds stays in escrow. The fee goes to the treasury,
less the model developer's share.

**Release.** As vouchers settle, the provider is released `max(0, value delivered - advance paid)`, capped at what is
in escrow. Delivery first earns back the advance, then draws the escrow.

**Bond.** Listing locks 20% of the block's reserve value from the provider's free bond. Clearing resizes the lock to
20% of actual proceeds; if the provider's free bond cannot cover that, clearing fails with `InsufficientBond` and,
after `clear_grace_secs`, anyone can cancel the block and buyers take their deposits back.

**Missed versus expired.** A miss is a request the provider failed to serve while the buyer had claims to pay for it.
The verification service reports misses on chain per channel, with a hash of the evidence. Claims the buyer never
used expire at settlement and their escrow goes to the provider. Counting unused claims as misses would hand every
buyer a free option on the penalty; the buyer's way out of unwanted claims is resale.

**Settlement.** After the window and a grace period for final vouchers and miss reports, `settle_block`:

1. values the misses at the clearing price and refunds them from escrow, taking any shortfall from the bond;
2. slashes a penalty of 50% of the missed value from the locked bond (capped at what is locked);
3. pays the remaining escrow to the provider (expired claims are the provider's revenue) and unlocks the rest of
   the bond.

The refund and penalty pool is shared pro rata across channels by their misses and paid by `claim_refund`.

**Payment channels.** A buyer moves claims into a channel and names a voucher signer, usually an agent's session key.
A voucher is `ed25519("CUSP-VOUCHER-V1" || channel || cumulative)`. Anyone can relay it; the program checks it
against the instructions sysvar (the ed25519 precompile instruction must come right before `settle_channel`) and only
accepts a cumulative total higher than the last one, which makes double redemption impossible. The gateway extends
one request of credit: it will not serve a channel again until the previous response is covered by a voucher.

**Receipts.** The provider node signs a receipt per request. The gateway checks it before charging anything, and the
buyer's SDK checks it again before signing the voucher (including that the tokens billed are the lower of the
gateway's own count and the receipt's, never more than the receipt says).

**Gateway safety (M0).** Every request that spends is signed by the channel's voucher signer; a header naming the
buyer authorises nothing. Requests are validated against the model's manifest before routing, providers see neither
buyer nor channel, each channel serves one request at a time, only provider faults become misses (sized at the
prompt plus the median completion, capped per channel per hour), deadlines follow `max_tokens`, and a voucher that
misses the grace period raises an alert instead of being written off. `gateway/src/policy.ts` holds the rules.

**Score.**

| Component | Weight | Measure |
|---|---|---|
| Delivery | 50% | delivered / (delivered + missed) |
| Uptime | 20% | probes ok / probes total |
| Spot checks | 20% | passed / (passed + failed) |
| Latency | 10% | 100% at 500 ms average or less, 0% at 5 s or more, linear between |

A component with no observations counts as 50%. The SDK's `scoreBreakdown` matches the program to the basis point.

**Roles.** The admin sets parameters and withdraws the treasury. The attestor (the verification service's key) is
the only account that can report misses and post attestations. That is a trusted role in this version, limited by
on-chain caps: a reported miss cannot exceed the channel's unserved balance and must land inside the window plus
grace. Clearing, bid settlement, voucher settlement and block settlement are permissionless.

## The stub model

Local providers are backed by `gateway/src/stub-model.ts`, a clearly labeled stub: it returns deterministic
word-salad that starts with `[stub]`, sets `x-cusp-stub: true` and a `cusp-stub-` system fingerprint, and registers
its models under the `cusp-stub/` prefix. It is not a language model. It exists because the property verification
depends on is real: the output is a deterministic function of the weights and the request, so a verifier holding the
reference weights recomputes it and catches a node running other weights. A real deployment puts
`provider-node.ts` in front of vLLM, llama.cpp or any OpenAI-compatible server; nothing else changes.

The e2e uses small blocks (6,000 to 12,000 tokens) so that a stub can deliver a meaningful share of them within a
60-second window; its dollar amounts are fractions of a cent. The product-doc-scale numbers are checked in the
LiteSVM worked example above, and the local stack seeds doc-scale blocks.

## Tests

`protocol/scripts/test.sh` runs all of them against the compiled program in LiteSVM, with the ed25519 precompile
enabled.

| File | Covers |
|---|---|
| `lifecycle.rs` | the worked example end to end; unused claims expiring to the provider |
| `auction.rs` | listing validation, commit and reveal failures, reveal checks, **late reveal fails and is refunded in full**, clearing timing and partial fills, undersubscribed blocks, bond needed at clear, no reveals cancels, cancel rules, the bid cap, commitments bound to the bidder |
| `channel.rs` | open and fund, cleared-block requirement, voucher settlement and burn, **double redeem fails**, signature checks (wrong signer, wrong message, missing precompile), settlement after grace fails, close after dispute, miss reporting rules |
| `registry.rs` | admin-only config and validation, treasury withdrawal, model registry and developer route, the provider bond lifecycle, attestation rules |
| `resale_settle.rs` | the resale board and fees, resale closing with the window, settle timing and refund rules, **slashing when delivery is below the advance**, pro-rata refunds across channels |
| `math.rs` | unit tests for clearing, the fee split, release, the settlement split and Score |

Every one of the 27 instructions is exercised, including its failure paths. The SDK and gateway have unit tests for
units, vouchers, receipts, Score parity with the program, PDAs, the stub, request signing, the real-money floors,
gateway sessions (serialization, resume, crash recovery, metering) and every gateway safety rule in `policy.ts`. `scripts/e2e.sh` is the integration
test.

## What the e2e run shows

From a run on solana-test-validator 4.1.2:

```
Atlas Compute  cleared at $0.30/1M, sold 12,000 tokens, proceeds $0.0036; advance $0.00108 less fee $0.00018 = $0.0009 to the provider now
✓ late reveal rejected: dave revealed after the deadline: RevealClosed
✓ every response carried a valid provider-signed receipt: 10 receipts checked against the chain
✓ voucher settled on chain: 4,150 tokens settled
✓ forged buyer header gets 401: HTTP 401 for a request that names alice and signs nothing
✓ a replayed signed request gets 401: first HTTP 400 (invalid, refused before routing), replay HTTP 401
✓ provider 400 on a bad request records no miss: misses 0 -> 0; 1 held for verifier replay
✓ restarted session resumes from its own voucher: new session object, same key: owed 4150 -> 4259, voucher signed
✓ 10 concurrent requests through one session all served, one at a time: peak provider calls on one channel: 1
✓ the gateway serves one request at a time per channel: statuses: 429 429 200 429 429 429 429 429 429 429
✓ a 25 s generation is served and records no miss: 1000 tokens from Borealis in 25.0s (the old fixed 15 s limit made this a miss)
✓ pinned to Borealis: HTTP 502, miss of 109 tokens recorded against Borealis GPU
✓ unpinned request routed to a healthy provider: served by Atlas Compute, receipt verified
✓ token inflation above max(1%, 32) is flagged and the lower count billed: Cirrus signed for 409 tokens, the gateway counts 209; carol paid for 209
✓ spot checks catch the substitution: Cirrus 27 failed, Atlas 28 passed
✓ a past-grace voucher raises an alert and is not marked settled: voucher for 41 tokens (41 unsettled) can no longer settle: GraceOver
✓ Borealis: 218 tokens missed -> refund $0.000061 at the clearing price + penalty $0.000031 slashed from the bond

provider        bond        slashed    delivered  missed  uptime  spot checks      score
Atlas Compute   $40.00      $0.00      5158       0       98/98   75 ok / 0 fail   100.0
Borealis GPU    $39.999969  $0.000031  1010       218     23/78   21 ok / 0 fail   76.2
Cirrus Cloud    $40.00      $0.00      627        0       78/78   0 ok / 74 fail   80.0

PASS: 32/32 checks
```

## Program id

`7JkpSxtF48dJx37B5A8oMPYg6cpxRhSXnPntvo7KRLhM`. Its keypair is committed at `protocol/keys/cusp-program-keypair.json`
so every local run deploys to the same address and the SDK's IDL matches. That key is public and is for local use
only: anyone holding it could claim the address on a public cluster. Before any devnet deployment, generate a fresh
program key outside the repository, update `declare_id!`, `Anchor.toml` and the IDL, and keep the upgrade authority
off this machine's test keys.

## Not built yet

- Devnet or mainnet deployment, real USDC, and audits.
- Hardware attestation of provider machines.
- Streaming responses through the gateway.
- Tranches in the vault and the credit facility (both parked in the product doc).
- A decentralized or multi-party attestor. Today one key reports misses and attestations.
- The doc's suggested Codama client generation (the SDK covers the same surface by hand over Anchor's IDL).
