# CUSP protocol

This is the working protocol behind CUSP, the forward market for inference on Solana: an Anchor program, an
OpenAI-compatible gateway with a verification service, and a typed TypeScript SDK. Localnet is the default
everywhere: it runs end to end on a local validator, and the cluster, USDC mint, program id and every authority are
configuration. Nothing has been deployed to a public cluster and no real funds are involved. What a mainnet launch
still needs, and the launch checklist, are in [mainnet-readiness.md](mainnet-readiness.md).

## Run it

One command builds what is missing, starts a throwaway validator, deploys the program and runs the whole market
cycle through real services:

```
scripts/e2e.sh
```

It prints each step and a final report (providers, blocks, the CUSP Curve and every balance), checks 29 outcomes,
and exits non-zero if any fails. The run also replays the mainnet launch ceremony on localnet (a front-run
`init_config` is refused, the upgrade authority initializes the config and then hands itself to a multisig
stand-in through `scripts/deploy.sh`) and an emergency pause drill. A run takes about two minutes, most of it waiting on the chain clock for the
compressed auction and delivery window. Add `--build` to rebuild the program first.

The other entry points:

| Command | What it does |
|---|---|
| `protocol/scripts/test.sh` | the program's test suite (LiteSVM, 62 integration tests and 8 unit tests in a few seconds) |
| `protocol/scripts/build.sh` | `anchor build` (with the localnet program key when you hold it), then copies the IDL and TS types into `sdk/src/idl/`. `--mainnet` builds the release artifact instead (see mainnet-readiness.md) |
| `scripts/deploy.sh` | deploys the program and hands its upgrade authority to governance. Localhost only unless `CUSP_ALLOW_PUBLIC_CLUSTER=1`; never accepts the localnet program id off localhost |
| `scripts/local-stack.sh` | a long-running local market to build apps against: seeded data, gateway, provider nodes, a test faucet. See `sdk/README.md` |
| `(cd sdk && npm test)`, `(cd gateway && npm test)` | TypeScript unit tests |

Prerequisites, all checked by the scripts: the Solana (Agave) CLI with `solana-test-validator` (built with 4.1),
Anchor CLI 1.2 with `cargo-build-sbf` (only to rebuild the program), Rust, and Node.js 22.

Ports: RPC 18899 (websocket 18900), Solana faucet 19900, gateway 18080, test faucet 18090, stub models 18101-18103,
provider nodes 18201-18203, validator gossip 19100 and dynamic ports 19101-19400. Each can be moved with an
environment variable (`CUSP_RPC_PORT`, `CUSP_GATEWAY_PORT`, `CUSP_STUB_PORT`, `CUSP_NODE_PORT` and so on, listed at
the top of each script), and the scripts check every one is free before starting. The scripts pass the RPC
URL and keypair to every Solana command and never read or change your Solana CLI config.

## Layout

```
protocol/                      Anchor workspace
  programs/cusp/src/
    lib.rs                     45 instructions
    state.rs                   accounts: Config, ModelEntry, Provider, Block, BidBook, Bid, Channel, Listing
    math.rs                    clearing, fee split, release, settlement split, Score (pure, unit tested)
    voucher.rs                 voucher message (Foundation format) and ed25519 precompile checks, single and batch
    instructions/              config, registry, auction, channel, attest, resale, settle
  programs/cusp/tests/         LiteSVM tests: lifecycle, auction, channel, governance, registry, resale_settle,
                               settlement, halts, economics
  keys/README.md               the localnet program key is not committed (see "Program id" below)
  scripts/build.sh, test.sh
sdk/                           @cusp/sdk: CuspClient, CuspGatewaySession, units, crypto, receipts, manifests,
                               halt clocks, Score
gateway/
  src/gateway.ts               OpenAI-compatible gateway, settlement relayer, verification service
  src/provider-node.ts         runs in front of any OpenAI-compatible model server, signs receipts
  src/stub-model.ts            the labeled stub model server for local runs
  src/e2e/cycle.ts             the scenario scripts/e2e.sh runs
  src/e2e/stack.ts             the seeded market scripts/local-stack.sh runs
scripts/e2e.sh, local-stack.sh, deploy.sh, lib/local-validator.sh
```

## How it maps to the product doc

### Components

| Product doc | Here |
|---|---|
| Vault: escrow of buyer prepayment, the advance and the release (tranches off) | Per-block USDC escrow PDA. `clear_auction` credits the 30% advance to the provider's vault; `settle_channel` and `settle_batch` release escrow as tokens are delivered; `settle_block` releases the rest, scaled by attested availability where claims expired. Fees accrue in the escrow until `sweep_fees` moves them to the treasury. The provider withdraws with `withdraw_bond`. No tranches |
| Auction: primary block sale and payout of slashed bonds | `list_block`, `commit_bid`, `reveal_bid`, `clear_auction`, `settle_bid`, `cancel_block`. Slashed bond pays buyers through `settle_block` and `claim_refund` |
| Settlement gateway: burns claims against signed delivery receipts | `open_channel`, `fund_channel`, `settle_channel` and `settle_batch` (ed25519 vouchers verified on chain, claims burned), `set_signer`, `revoke_signer`, `finalize_settlement`, `cancel_settlement`, `request_close_channel`, `close_channel`; off chain, `gateway/src/gateway.ts` |
| Attestation: delivery records, spot check results and Score | `report_miss`, `attest_provider` and `attest_availability` write the record on chain; the gateway's verification service produces them |
| Credit: none, parked | Not built |
| Claim token | One SPL mint per block (6 decimals, one base unit per inference token), minted to winners by `settle_bid`, transferable |
| Delivery receipts: signed usage vouchers per channel, claimed on chain in batches | Buyer-signed cumulative vouchers per channel in the Solana Foundation payment-channel format. `settle_batch` settles up to 16 of one block in one instruction (14 fit a 4 KB transaction, 2 a legacy one); the gateway settles the latest voucher per channel every few seconds |
| Verification: random spot checks against reference outputs | The verification service sends random prompts to every provider and compares the output with the reference output for the registered weights. Hardware attestation is not built |
| Slashing: missed tokens refunded at the clearing price, plus a penalty from the bond | `settle_block`: refund at the clearing price from escrow (then bond if escrow is short), plus a 50% penalty from the bond |
| CUSP Score: share delivered, uptime, latency, spot check pass rate | Raw inputs on the `Provider` account, plus `score_bps` recomputed on every update (formula below) |
| CUSP Curve: clearing and resale prices by model and delivery month | `getCurve()` in the SDK, built from cleared blocks and resale fills (`AuctionCleared` and `ResaleFilled` events carry the same points) |
| Resale board with a 1% fee | `list_resale`, `buy_resale`, `cancel_resale`. Listings escrow the claims; the seller pays the fee |
| 5% primary fee | Taken at clearing into the block's escrow; `sweep_fees` (permissionless) moves it to the treasury |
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
| At sale | 30% advance, 5% fee | $75 credited to the provider's vault ($90 advance less the $15 fee, which accrues in the block's escrow and reaches the treasury at the next `sweep_fees`, with $3 of it owed to the model developer at a 20% share); $210 of escrow is the buyers' |
| Buyer A | buys 600M for $180, uses 450M, resells 150M at $0.33 | after the 1% resale fee A receives $49.005; net cost $130.995, $0.2911 per 1M used |
| Delivery | | 900M delivered, 100M missed |
| Settlement | refund plus penalty | $30 refund from escrow, $15 penalty slashed from the locked bond, $45 to the buyers who were missed; the provider earned $255 and withdraws $340 (its $100 bond plus $255 less the $15 penalty) |
| Score | | 7000 after delivery and misses; 8800 once uptime, latency and spot checks are attested |

### The add-ons (Solana Foundation RFS: an open marketplace for AI inference)

| Request | Here |
|---|---|
| Choose, verify and pay providers through one interface | One OpenAI-compatible endpoint. The gateway picks among the providers whose claims the buyer holds (health, then Score, then remaining balance), verifies the receipt, and pays with the buyer's voucher. Existing OpenAI SDK code works by swapping `fetch` for `CuspGatewaySession.fetch` |
| Permissionless provider join | `register_provider` needs only a USDC bond at or above `min_provider_bond`, up to 8 receipt keys and the hash of an off-chain manifest. There is no allowlist |
| Proof of which model served a request | Every response carries a receipt signed by one of the provider's registered receipt keys: model, reference weights hash, request hash, response hash, tokens, latency. The SDK verifies it against the chain. A signature proves who claimed to serve what; spot checks against reference outputs are what catch a provider running other weights (the e2e shows Cirrus doing exactly that and failing every check) |
| Reputation | The CUSP Score inputs and score on the `Provider` account, written only by the attestor and by settlement |
| Payment channels | `Channel` accounts holding claims, cumulative ed25519 vouchers in the Foundation's 50-byte format verified through the ed25519 precompile, a per-channel signer policy (hourly cap, key expiry, managed mode with a cancellable 24 h lock), and a dispute period for unilateral close |
| Usage funding open-source model developers | Working local feature. `register_model` records a developer address and `dev_share_bps` (capped by `max_dev_share_bps`). Once governance has verified the route (`verify_model`), that share of every primary and resale fee on the model accrues to the model and anyone can pay it out to the developer's USDC account with `claim_dev_fees`. The e2e prints the developer's balance |

## Mechanism details

These are the choices made where the product doc does not spell out the rule.

**Units and rounding.** USDC amounts are micro-USDC. One claim base unit is one inference token. Prices are
micro-USDC per 1M tokens. Any amount a participant owes rounds up and any payout rounds down, so the escrow can never
pay out more than it holds.

**Sealed bids.** A bid is `sha256("CUSP-BID" || block || bidder || price || qty || salt)` plus a USDC deposit of at
least `min_bid_deposit`. Binding the bidder stops copying someone else's commitment. A reveal must match the
commitment, meet the reserve, fit the deposit and land before `reveal_end`. Bids that are never revealed, or revealed
late, get the full deposit back at `settle_bid`. Up to 64 bids per block; the minimum deposit makes filling those
slots to shut other bidders out cost real capital for the whole auction.

**Clearing.** Revealed bids rank by price, highest first (ties go to the earlier reveal). The block fills from the top, and every winner
pays the price of the lowest bid that received an allocation. A block that sells less than its quantity still
clears at that price; with no valid bids, clearing cancels it.

**Fee and advance.** At clearing, the advance is 30% of proceeds. The 5% fee is taken out of the advance, so the
provider is credited advance minus fee immediately and 70% of proceeds stays in escrow for the buyers. The fee stays
in the block's escrow, counted in `fees_accrued`, and the model developer's share of it (on verified models) in
`dev_fees_accrued`.

**No shared writes per trade (P-3).** Clearing, bid settlement, voucher settlement and resale never write the config
or the model account, so trades on different blocks never contend for the same account. Fees and the
config's and model's counters (blocks, tokens sold and delivered, fees) roll up when anyone calls `sweep_fees` on the
block; that moves the accrued fees to the treasury and records the developer's share as owed for `claim_dev_fees`.
`close_block` requires a final sweep.

**Pull payments.** The program never pushes USDC to an account a participant controls in the middle of a market
step. Provider proceeds (advance, releases, settlement) are credited to the provider's own vault, the same PDA that
holds its bond, and leave through `withdraw_bond` once free; developer fees wait in the block escrow and then the treasury. Refunds and bid
deposits go to the owner's USDC account, but those steps only affect that owner. So nobody can block clearing,
settlement or a resale by closing or freezing their own token account.

**Release.** As vouchers settle, the provider is released `max(0, value delivered - advance paid)`, capped at what is
in escrow. Delivery first earns back the advance, then draws the escrow.

**Bond.** Listing locks 35% of the block's reserve value from the provider's free bond. Clearing resizes the lock to
35% of actual proceeds. The advance is credited first, so the provider's free bond includes it; whatever still cannot
be locked is recorded as `bond_shortfall` instead of failing. Clearing never fails for bond reasons, so a provider
who dislikes the revealed bids cannot back out of the sale by withdrawing bond.

**Delivering nothing never pays (P-17).** The program refuses any parameter set where a provider that takes the
advance and delivers nothing could come out ahead once the misses are recorded: `bond + fee >= advance + margin`
and `penalty + fee >= margin`, with `bond_margin_bps` at 10 points by default. A unit test sweeps a grid of
parameters and proceeds and checks that every set the program accepts leaves a full default at least the margin
under water. With the defaults (30% advance, 5% fee, 35% bond, 50% penalty) a full default costs the provider 15%
of proceeds. These are the shape of decision K8's recommended option; the numbers are provisional until it is
decided and can be set at deploy. The guarantee does not cover a block cleared with a `bond_shortfall` (the provider
did not have the free bond to lock), which the block records and the SDK shows.

**Throughput floor (P-17).** A listing must promise enough throughput to deliver: `min_tpm x window minutes x
10,000 >= quantity x min_tpm_coverage_bps`, 1.5x the quantity by default. The SDK's `minTpmFor` gives the smallest
`min_tpm` that passes.

**Parameters per block.** A block records the fee, advance, bond and penalty rates, the grace and dispute periods,
the halt cap and the expiry claim period in force when it was listed, and uses those for its whole life. Governance changes apply to new blocks only. Fees are
capped at 20% and durations at 90 days in the program itself.

**Missed versus expired.** A miss is a request the provider failed to serve while the buyer had claims to pay for it.
The verification service reports misses on chain per channel, with a hash of the evidence. Claims the buyer never
used expire at settlement. Counting unused claims as misses would hand every buyer a free option on the penalty; the
buyer's way out of unwanted claims is resale. But a provider that turns buyers away could otherwise keep their
escrow by letting the claims expire, so the escrow for expired claims follows the provider's availability over the
window (P-17): the attestor records it with `attest_availability` (it starts at `default_availability_bps`, 100% by
default), the provider gets that share, and the rest is held in `expiry_pool` for the holders of the expired claims,
who redeem it pro rata with `redeem_expired`. What is not redeemed within `expiry_claim_secs` (30 days by default)
goes to the treasury when the block closes.

**Settlement.** After the window and a grace period for final vouchers and miss reports, `settle_block`:

1. values the misses at the clearing price and refunds them from escrow, taking any shortfall from the bond;
2. slashes a penalty of 50% of the missed value from the locked bond (capped at what is locked);
3. pays the remaining escrow to the provider, scaled by attested availability when claims expired (the rest is held
   for their holders, as above), and unlocks the rest of the bond.

The refund and penalty pool is shared pro rata across channels by their misses and paid by `claim_refund`.

**Payment channels.** A buyer moves claims into a channel and names a voucher signer, usually an agent's session key.
A voucher is an ed25519 signature over the Solana Foundation payment-channel message, 50 bytes:
`[0x56, 0x01] || channel || cumulative (u64 LE) || expires_at (i64 LE, 0 = never)`. Anyone can relay it; the
program checks it against the instructions sysvar (the ed25519 precompile instruction must come right before
`settle_channel`) and only accepts a cumulative total higher than the last one, which makes double redemption
impossible. The gateway extends one request of credit: it will not serve a channel again until the previous response
is covered by a voucher.

`settle_batch` settles up to 16 vouchers of one block in one instruction, against one ed25519 instruction carrying
all the signatures (each offset must point into that instruction). Entry *i* of the batch is signature *i*, and the
channels and their vaults follow as remaining accounts. A voucher that can no longer settle (channel closed, not newer,
over the deposit, expired, revoked or wrong signer, over the hourly cap, a settlement pending, paused) is skipped with a
`VoucherSkipped` event instead of failing the batch; a batch that does not match its signatures fails as a whole. One
`BatchSettled` event lists every entry that settled or was queued. Fourteen vouchers fit a 4 KB transaction at about
93k compute units (`tests/settlement.rs`); a legacy 1,232-byte transaction holds two, which is what the SDK sends.

The owner sets a signer policy at open or with `set_signer`: an hourly settlement cap, a key expiry (vouchers must
expire no later than the key), and a mode. In `managed` mode, for keys a service holds on the buyer's behalf, each
settlement waits 24 hours, during which the guardian or the admin can cancel it; after that anyone can
`finalize_settlement`. `revoke_signer` stops a key at once, even during a pause.

**Provider manifests (P-8).** Endpoints are not on chain. A provider registers up to 8 receipt keys (one per
serving node), a statement key and the sha256 of its off-chain manifest, which lists its endpoints and the same keys
(`sdk/src/manifest.ts`). The gateway accepts a manifest only when its hash matches the chain and every key in it is
registered, and stops routing to the provider as soon as either changes. `update_provider` rotates any of them.

**Receipts.** The provider node signs a receipt per request (ed25519 over `"CUSP-RECEIPT\n" + canonical JSON`). The
gateway checks it before charging anything, and the buyer's SDK checks it again before signing the voucher (including
that the tokens billed are the lower of the gateway's own count and the receipt's, never more than the receipt says).

**Gateway safety (M0).** Every request that spends is signed by the channel's voucher signer; a header naming the
buyer authorises nothing. Requests are validated against the model's manifest before routing, providers see neither
buyer nor channel, each channel serves one request at a time, only provider faults become misses (sized at the
prompt plus the median completion, capped per channel per hour), deadlines follow `max_tokens`, and a voucher that
misses the grace period, or that `settle_batch` skips, raises an alert instead of being written off.
`gateway/src/policy.ts` holds the rules.

**Score.**

| Component | Weight | Measure |
|---|---|---|
| Delivery | 50% | delivered / (delivered + missed) |
| Uptime | 20% | probes ok / probes total |
| Spot checks | 20% | passed / (passed + failed) |
| Latency | 10% | 100% at 500 ms average or less, 0% at 5 s or more, linear between |

A component with no observations counts as 50%. The SDK's `scoreBreakdown` matches the program to the basis point.

**Roles.**

| Role | Who | Can |
|---|---|---|
| Upgrade authority | the deployer, then a Squads vault | upgrade the program; the only key `init_config` accepts |
| Admin | a Squads vault | set parameters (within the program's caps), assign each role with `set_role`, propose a new admin (`propose_admin`, then the new key signs `accept_admin`), verify model developer routes, pause or renew a pause, unpause, lift a freeze, cancel a managed settlement, withdraw protocol fees |
| Guardian | a fast-response key or a smaller multisig | start a 72-hour pause when none is in force (it cannot extend its own), cancel a managed settlement |
| Emergency | a separate cold key | freeze everything for 72 hours (no renewal while it holds), unpause, lift its freeze, remove the guardian or the attestor |
| Fee recipient | any address | receive treasury withdrawals; nothing else can |
| Attestor | the verification service's key | report misses, post attestations and record availability |

The attestor is a trusted role, limited by on-chain caps: a reported miss cannot exceed the channel's unserved
balance and must land inside the window plus grace. Clearing, bid settlement, voucher settlement, block settlement,
refunds, fee sweeps, expired-claim redemption, developer fee claims and closing finished accounts are permissionless.
Every instruction emits its events as a self-CPI signed by the program's event authority (`emit_cpi!`), so an
indexer reads them from inner instructions and a log line cannot forge one; the SDK's `eventsOf` decodes them.

**Pause and freeze (P-5).** A pause lasts at most 72 hours and lapses on its own. The guardian can start one only
when none is in force, so it cannot keep the protocol paused; the admin can pause or renew. The admin or the
emergency key unpauses. While a pause holds, everything that opens a position or moves a market forward fails with
`Paused`: registering, listing, bidding and revealing, clearing, opening and funding channels, voucher settlement
(except on a channel whose close is pending, so a buyer's exit is never stuck behind a pause), miss reports and
attestations, resale listing and buying, and block settlement. Exits stay open: withdrawing free bond, settling bids
(deposit refunds), requesting and closing channels, revoking a voucher key, cancelling listings and blocks, claiming
refunds, sweeping fees, redeeming expired claims, claiming developer fees, closing finished blocks, and governance.

The emergency key can instead freeze everything, exits included, for 72 hours; it cannot renew a freeze while one
holds, and the emergency key or the admin can lift it early. Freezing is for an exploit in progress, where exits are
the attack.

Halts stop the clocks (P-18). Every block deadline (commit, reveal, window, grace, the channel dispute period) runs
on the block's own clock: chain time less the seconds the protocol has been paused or frozen since the block was
listed, capped at `max_clock_stop_secs` (7 days by default). So a halt never eats a buyer's delivery window or a
provider's grace period, and since the clock never runs backwards, no deadline that has passed reopens. A channel's
dispute period is measured the same way from its close request. The SDK's `blockTime` and `blockPhase` use the same
clock.

**Rent and closing accounts (P-9).** Whoever pays an account's rent is recorded as its `rent_payer` and gets the
rent back when it closes, so an app can sponsor its users' bids, channels and listings. Bids close at `settle_bid`
and listings at `cancel_resale`; channels at `close_channel`. Once a block is settled anyone may close its leftover
channels and listings (claims there have expired and are burned, or returned to the holder while escrow is held for
expired claims; the rent goes back to the payer), crank its refunds, and finally `close_block`, which needs a final
`sweep_fees` and sends escrow rounding dust, and any expiry escrow left unredeemed after `expiry_claim_secs`, to the
treasury, and the rent of the block, bid book and escrow to the provider. A block only closes when every bid is
settled, every channel and listing is closed and every refund is claimed. Claim mints stay, because SPL mints cannot
be closed.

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
| `settlement.rs` | **14 vouchers in one `settle_batch` fit a 4 KB transaction** (size and compute asserted), stale entries skipped instead of failing (not newer, over deposit, expired, closed, wrong signer, duplicate), every way a batch can mismatch its signatures, voucher expiry, signer rotation and revocation (also while paused), the hourly cap and key expiry, the managed-mode lock and its cancellation, the largest batches inside the heap |
| `halts.rs` | **a guardian pause lapses after 72 hours and cannot be extended**, halts stop block clocks up to the cap, a lapsed pause stops the clock only while it held, roles set one at a time, **an emergency freeze halts exits and cannot be renewed**, the emergency key removes the guardian or the attestor only |
| `economics.rs` | **trades write no shared account** and a sweep moves the fees, the P-17 invariants and the throughput floor at their boundaries, **expired escrow follows availability** and holders redeem it, sponsored rent comes back to the payer, events are CPI inner instructions (a fake event authority fails), `security.txt` is in the binary |
| `auction.rs` | listing validation, commit and reveal failures (including the minimum deposit), reveal checks, **late reveal fails and is refunded in full**, clearing timing and partial fills, undersubscribed blocks, **a provider cannot back out of a sale**, bond shortfall recorded, no reveals cancels, cancel rules, the bid cap, commitments bound to the bidder |
| `channel.rs` | open and fund, cleared-block requirement, voucher settlement and burn, **double redeem fails**, signature checks (wrong signer, wrong message, missing precompile), settlement after grace fails, close after dispute, miss reporting rules |
| `governance.rs` | **only the upgrade authority can initialize** (front-run, look-alike ProgramData and immutable-program cases, 6-decimal mint), two-step admin handover, parameter caps, live blocks keep their listing parameters, **pause halts entries and keeps exits open**, refunds claimable while paused, treasury pays the fee recipient only and never developer fees, block accounts close once nothing depends on them |
| `registry.rs` | model registry and developer route, **a squatted model earns nothing until verified**, developer fees pulled by the developer only, the provider bond lifecycle, attestation rules |
| `resale_settle.rs` | the resale board and fees, resale closing with the window, settle timing and refund rules, **slashing when delivery is below the advance**, pro-rata refunds across channels |
| `math.rs`, `shared.rs` | unit tests for clearing, the fee split, release, the settlement split, Score, **a parameter grid showing a full default never pays when the P-17 check accepts**, the throughput floor, and the settlement mint rule (run with and without the `mainnet` feature) |

Every one of the 45 instructions is exercised, including its failure paths. The SDK and gateway have unit tests for
units, the voucher layout, the batch ed25519 layout, manifests, halt clocks, receipts, Score parity with the program,
PDAs, the stub, request signing, the real-money floors, gateway sessions (serialization, resume, crash recovery,
metering) and every gateway safety rule in `policy.ts`. `scripts/e2e.sh` is the integration test.

## What the e2e run shows

From a run on solana-test-validator 4.1.2 (excerpt):

```
✓ front-run init refused: NotUpgradeAuthority
✓ upgrade authority handed to the multisig: CWmi…pMQ4 via scripts/deploy.sh
✓ a manifest that does not match the chain is refused: HTTP 422
✓ late reveal rejected: dave revealed after the deadline: RevealClosed
✓ voucher settled on chain: 4,150 tokens settled
✓ forged buyer header gets 401: HTTP 401 for a request that names alice and signs nothing
✓ a replayed signed request gets 401: first HTTP 400 (invalid, refused before routing), replay HTTP 401
✓ provider 400 on a bad request records no miss: misses 0 -> 0; 1 held for verifier replay
✓ restarted session resumes from its own voucher: new session object, same key: owed 4150 -> 4259, voucher signed
✓ 10 concurrent requests through one session all served, one at a time: peak provider calls on one channel: 1
✓ the gateway serves one request at a time per channel: statuses: 200 429 429 429 429 429 429 429 429 429
✓ new listings refused while paused
✓ alice closed her filled listing while paused (exits are never blocked)
✓ the guardian cannot extend its own pause
✓ the guardian cannot unpause
✓ block clocks stop while paused: Atlas's clock is 3s behind the chain
✓ a 25 s generation is served and records no miss: 1000 tokens from Borealis in 25.0s (the old fixed 15 s limit made this a miss)
✓ pinned to Borealis: HTTP 502, miss of 109 tokens recorded against Borealis GPU
✓ attestor recorded Borealis's availability at 50%: half the escrow for its expired claims is held for their holders
✓ token inflation above max(1%, 32) is flagged and the lower count billed: Cirrus signed for 409 tokens, the gateway counts 209; carol paid for 209
✓ spot checks catch the substitution: Cirrus 27 failed, Atlas 28 passed
✓ a past-grace voucher raises an alert and is not marked settled: voucher for 41 tokens (41 unsettled) can no longer settle: GraceOver
✓ Borealis: 218 tokens missed -> refund $0.000061 at the clearing price + penalty $0.000031 slashed from the bond
✓ bob redeemed the escrow held for his expired Borealis claims: 4,772 tokens -> $0.000558
✓ treasury paid to the fee recipient only: $0.000271
✓ every escrow emptied
✓ block accounts closed, rent back to providers

provider          earned    slashed  delivered  missed  expired   uptime     spot checks  latency avg  score
Atlas Compute   $0.00342      $0.00       4459       0     7541  102/102  75 ok / 0 fail         21ms  100.0
Borealis GPU   $0.000977  $0.000031       1010     218     4772    24/80  23 ok / 0 fail        831ms   76.4
Cirrus Cloud   $0.001254      $0.00        627       0     5373    82/82  0 ok / 75 fail          9ms   80.0

PASS: 44/44 checks
```

## Program id

Localnet: `7JkpSxtF48dJx37B5A8oMPYg6cpxRhSXnPntvo7KRLhM`, fixed in `declare_id!`, `Anchor.toml` and the SDK's IDL so
every local run uses the same address. Its keypair is not in the repository: whoever holds a program keypair can take
that address on a public cluster. Without it, the local scripts load the built program at genesis at that id, with
the run's deployer key as upgrade authority; with it at `protocol/keys/cusp-program-keypair.json` (gitignored), they
deploy through `scripts/deploy.sh` (`protocol/keys/README.md`). `scripts/deploy.sh` refuses the localnet id anywhere
but localhost. The mainnet id is a separate `declare_id!` behind the `mainnet` cargo feature, set in the key
ceremony; until then it is a placeholder and `protocol/scripts/build.sh --mainnet` refuses to build a release.

## Not built yet

- A mainnet launch: external audit, the Squads multisig and key ceremony, monitoring and a production attestor.
  [mainnet-readiness.md](mainnet-readiness.md) lists what is ready, what remains and the launch checklist.
- Hardware attestation of provider machines.
- Streaming responses through the gateway.
- Tranches in the vault and the credit facility (both parked in the product doc).
- A decentralized or multi-party attestor. Today one key reports misses and attestations.
- The doc's suggested Codama client generation (the SDK covers the same surface by hand over Anchor's IDL).
