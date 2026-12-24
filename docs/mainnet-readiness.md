# Mainnet readiness

Where CUSP stands against a mainnet launch: what has been hardened and tested, what still needs to happen, and the
launch checklist.

**Status.** The code is ready for an external audit. It is not ready to launch. Nothing has been deployed to a public
cluster, no mainnet program key exists, and no real funds or keys have been used. Localnet stays the default
everywhere, and every check below runs against a local validator or LiteSVM.

## What is ready

### Configuration instead of hard-coded values

| Setting | Where it is set | Localnet default | Mainnet |
|---|---|---|---|
| Cluster and RPC | SDK `clusterConfig(name, rpcUrl?)`; gateway `--cluster` / `CUSP_CLUSTER` and `--rpc` / `CUSP_RPC` | `localnet`, `http://127.0.0.1:18899` | `mainnet-beta`, ideally with a dedicated RPC provider |
| Program id | `declare_id!` in `lib.rs`, one per cargo feature; SDK `createCuspClient({ programId })`; gateway `--program-id` / `CUSP_PROGRAM_ID` | `84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE` (program v2, live on devnet; its keypair is never committed). The retired v1 id `7JkpSx…KRLhM` had its keypair in public git history: never deploy to it on any cluster | set in the key ceremony. Until then it is a placeholder and `build.sh --mainnet` refuses to build |
| Settlement mint | `init_config`'s `usdc_mint`. It must have 6 decimals; built with `--features mainnet`, it must be USDC | a test mint the scripts create | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (`MAINNET_USDC_MINT`). The gateway refuses to start if the config uses another mint |
| Upgrade authority | `scripts/deploy.sh set-upgrade-authority --new-authority <vault>` | the local deployer, then a stand-in key in the e2e | the Squads vault |
| Admin | `init_config`'s `admin`, then `propose_admin` / `accept_admin` | the local deployer | the Squads vault |
| Guardian, attestor, fee recipient, emergency key | `init_config`'s `roles`, then one at a time with `set_role` (admin); the emergency key can remove the guardian or attestor | local keys | see "Roles" below |
| Fees, advance, bond, penalty, P-17 margin and throughput coverage, default availability, minimum bond, minimum bid deposit, grace and dispute periods, halt cap, expiry claim period | `ConfigParams` | the product doc's fees and advance; a 35% bond, 10-point margin and 1.5x throughput floor (`defaultConfigParams`) | as decision K8 settles; the program refuses any set where a full default pays |

The `V1` labels and devnet references are gone. Bids sign under `CUSP-BID` and receipts under `CUSP-RECEIPT`, and the
receipt carries no version field. Vouchers use the Solana Foundation payment-channel message (`0x56 0x01`, channel,
cumulative, expiry), so a wallet that signs Foundation vouchers signs CUSP ones. The gateway's own routes are `/cusp/*`. Only `/v1/models` and
`/v1/chat/completions` keep the prefix, because those are the OpenAI API's paths and OpenAI clients expect them.
There is no devnet preset in the SDK. `Anchor.toml` has no mainnet program entry or wallet, so `anchor deploy` cannot
reach mainnet by accident.

The local-only conveniences are confined to localnet:

- the stub-model spot checks;
- the gateway's manual `POST /cusp/settle` and `/cusp/attest` triggers;
- the test faucet and the stub model server, which only the local scripts start.

`scripts/deploy.sh` refuses any URL but localhost unless `CUSP_ALLOW_PUBLIC_CLUSTER=1` is set. Even then it refuses
the localnet program id. It never reads or changes the Solana CLI config.

### Fixes from the instruction review

Every instruction was reviewed for:

- signer, owner and PDA checks;
- arithmetic overflow;
- rent and account closing;
- re-entrancy through CPI;
- price paths that would need an oracle.

These are the problems found and fixed, each with the test that shows it.

| # | Problem | Fix | Test |
|---|---|---|---|
| 1 | `init_config` made whoever called it first the admin, so anyone watching the deployment could take the protocol | only the program's upgrade authority, read from its ProgramData account, can call `init_config`; it can name another key (the multisig) as admin | `governance::only_the_upgrade_authority_can_initialize`; e2e step 2 (launch ceremony) |
| 2 | admin handover in one step: a typo would lose the protocol for good | `propose_admin` then `accept_admin`, which the new admin signs | `governance::admin_handover_is_two_step` |
| 3 | no way to stop the protocol in an incident | `set_paused`: the guardian starts a pause that lapses after 72 hours and cannot extend it; the admin can renew; the admin or emergency key unpauses. A pause blocks entries and market steps; exits stay open. `freeze` (emergency key) halts exits too, for 72 hours, without renewal. Halts stop block clocks, capped | `governance::pause_halts_entries_and_keeps_exits_open`, `pause_keeps_refunds_claimable`, the `halts.rs` suite; e2e pause drill |
| 4 | the admin could withdraw the treasury to any account, including fees owed to model developers | withdrawals go only to the configured fee recipient, and never below what developers are owed | `governance::treasury_pays_the_fee_recipient_only` |
| 5 | anyone could register a popular model id first and collect its developer fee share | a model earns the developer share only after governance verifies the route (`verify_model`); changing the developer clears the flag | `registry::squatted_model_earns_nothing_until_verified` |
| 6 | push payments: a developer or provider who closed or froze their own USDC account could make clearing, resale and settlement fail for everyone | pull payments. Provider proceeds are credited to the provider's bond vault (a program PDA) and withdrawn with `withdraw_bond`. Developer fees accrue in the block escrow, reach the treasury at `sweep_fees`, and `claim_dev_fees` pays them | `registry::developer_fees_are_pulled_by_the_developer_only`; `lifecycle::worked_example_end_to_end` |
| 7 | a provider who disliked the revealed bids could withdraw bond so that clearing failed with `InsufficientBond`, then let the block lapse | the advance is credited before the bond lock is resized, and any shortfall is recorded as `bond_shortfall` instead of failing clearing | `auction::provider_cannot_back_out_of_a_sale`, `auction::clear_records_bond_shortfall` |
| 8 | parameter changes applied to blocks already sold, so governance could change fees, penalties or deadlines under live positions | each block stores the parameters it was listed under and uses them for its whole life | `governance::live_blocks_keep_their_listing_parameters` |
| 9 | no upper bounds on fees or durations | fees at most 20%, grace and dispute periods at most 90 days, advance at least the fee | `governance::config_guard_rails` |
| 10 | 32 bid slots per block with any deposit; dust bids could fill the book and shut buyers out | 64 slots and a `min_bid_deposit` (1 USDC by default) | `auction::commit_and_reveal_failures`, `auction::bid_cap` |
| 11 | block, bid book and escrow rent was never reclaimed, and leftover channels and listings after settlement had no way out | `close_block`, once every bid, channel, listing and refund is done (counters on the block); after settlement anyone can close leftover channels and listings (expired claims burned, rent to the owner) and crank refunds (paid only to the owner) | `governance::block_accounts_close_once_nothing_depends_on_them`, `cancelled_block_closes_after_every_bid_is_refunded`; e2e step 20 |
| 12 | a settlement mint with the wrong decimals would mis-price everything | `init_config` requires 6 decimals; the `mainnet` build also pins mainnet USDC | `governance::only_the_upgrade_authority_can_initialize`, unit test `shared::settlement_mint_rules` (with and without the feature) |
| 13 | unchecked `+`/`-` at several balance updates | checked arithmetic at every balance and counter update, plus `overflow-checks = true` in the release profile as a backstop | the whole suite |

### Review conclusions where nothing needed fixing

**Signers, owners and PDAs.** Every program account is an Anchor `Account<>` with its PDA seeds and bump checked.
Cross-account links use `has_one`:

- block to provider, escrow, claim mint and book;
- provider to bond vault;
- config to treasury and mint.

The program-held token accounts (escrow, bond vault, treasury, channel vault) are reached only through those links.
A user's token account that receives funds is checked for the USDC mint and for the right owner (bidder, seller,
channel owner, developer, fee recipient). A token account that pays out is checked for the signer's authority. The
other checks:

- the instructions sysvar is checked by address;
- every `UncheckedAccount` is pinned by `address = ...`;
- role checks (admin, guardian, attestor, provider authority, channel owner, seller) are explicit constraints with
  named errors.

**Re-entrancy.** The program makes CPIs only to:

- the SPL Token program (`Program<Token>`, the classic program, not Token-2022, so there are no transfer hooks);
- the Associated Token program;
- the System program.

None of them can call back into CUSP. State is written before or alongside the transfers within one instruction,
and Solana does not allow a program to re-enter itself through another program it calls.

**Arithmetic.** Amounts are u64 micro-USDC, and products are computed in u128. Conversions back to u64 are either
`try_from` (value at price) or provably in range: a bps product with bps of at most 10,000, or a pro-rata share with
numerator at most denominator. Amounts owed round up and payouts round down, so the escrow cannot pay out more than it
holds. The `math.rs` unit tests and the lifecycle test check this to the micro-USDC.

**Prices without an oracle.** Prices come only from the sealed-bid auction (uniform clearing price) and resale
listings. A buyer bounds a resale price with `max_price`. Nothing reads an external price, so there is no oracle to
manipulate. Refunds for missed delivery use the block's own clearing price.

**Rent.** Bids close at `settle_bid`, listings at `cancel_resale` and channels at `close_channel`. Blocks, bid books
and escrows close at `close_block`. Claim mints stay open, because SPL Token cannot close a mint with supply history;
they cost about 0.0015 SOL per block.

## What remains before a real launch

1. **External audit.** At least one independent audit of the program, ideally two, plus a fix review. Scope:
   - `protocol/programs/cusp`;
   - the voucher and receipt formats in `sdk/src/crypto.ts` and `sdk/src/receipt.ts`;
   - the gateway's settlement and attestation logic.

   Freeze the code at a tagged commit first. A public bug bounty should follow, with a scope and payout table.
2. **Squads multisig.** Create a Squads v4 multisig (for example 3-of-5) whose members are hardware wallets held by
   different people. The **vault** address (vault index 0) becomes the upgrade authority and the admin; the multisig
   account's own address does not. Decide on a time lock for upgrades. Rehearse every governance action through
   Squads on a local validator or in a fork before launch:
   - update config and set each role;
   - pause, renew and unpause;
   - verify model;
   - withdraw treasury;
   - propose and accept admin;
   - upgrade.
3. **Key ceremony.** On an offline machine:
   - generate the mainnet program keypair, and paste its public key into the `mainnet` `declare_id!` in `lib.rs`;
   - generate the guardian key (a hardware wallet or a small, fast multisig), the emergency key (a separate cold
     key: it can freeze everything and remove the guardian or attestor), the attestor key and the gateway's relayer
     key;
   - pick the fee recipient (a Squads vault or a treasury wallet).

   Record every public key in a signed launch record. The deployer key needs only enough SOL for the deployment and
   holds the upgrade authority for minutes, until the handover.
4. **Verifiable build.** Build with `anchor build --verifiable -- --features mainnet` (or
   `protocol/scripts/build.sh --mainnet` for a quick check). Publish the source commit and the hash. After deployment,
   verify the on-chain bytes against the build (for example with `solana-verify`).
5. **Production attestor and spot checks.** The attestor is a single trusted key today. Its powers are capped on chain:
   - a miss cannot exceed a channel's unserved balance;
   - a miss lands only inside the window plus grace;
   - attestations only change Score inputs.

   - availability attestations only scale what a provider gets for expired claims, never above 100%.

   It still needs to run on hardened infrastructure, with key rotation through `set_role`, and the emergency key can
   remove it at once. Spot checks for real
   models need a reference deployment of each registered model's weights, with a tolerance for numeric
   non-determinism. Only the stub family is checked today, and only on localnet. A multi-party or staked attestor is
   future work.
6. **Gateway operations.** Run the gateway behind TLS with rate limiting. Fund the relayer and attestor with SOL and
   alert when they run low. Keep the data directory on durable storage. Run at least two independent gateways, so
   that buyers and providers do not depend on one operator.
7. **Monitoring and alerting.** Index program events: `AuctionCleared`, `VoucherSettled`, `BatchSettled`,
   `VoucherSkipped`, `MissReported`, `BlockSettled`, `FeesSwept`, `PauseSet`, `FreezeSet`, `RoleSet`, `ConfigUpdated`,
   `AdminProposed`, `TreasuryWithdrawn` and the rest. Events are self-CPIs signed by the program's event authority:
   read them from inner instructions (the SDK's `eventsOf`), not from logs. Alert on:
   - any governance event;
   - a pause or a freeze;
   - a managed-mode settlement queued above a threshold (the guardian has 24 hours to cancel it);
   - escrow balances that do not match block accounting;
   - a non-zero `bond_shortfall`;
   - blocks past their grace period that nobody has settled;
   - relayer and attestor balances;
   - failed settlement transactions;
   - a program upgrade.

   Run keepers for `clear_auction`, `settle_block`, `sweep_fees`, `finalize_settlement`, `claim_refund`,
   `claim_dev_fees` and `close_block`, since each is permissionless but needs someone to send it.
8. **Runbooks.** Write and rehearse runbooks for pause, renewal and unpause, a freeze, a compromised attestor,
   guardian or relayer key, a stuck block, and an emergency upgrade.
9. **Decisions for governance.** These are not engineering defaults and need an owner:
   - launch parameters (fees, advance, bond, penalty and margin per decision K8, the throughput coverage, minimum
     bond and minimum bid deposit for real USDC amounts);
   - the developer share cap;
   - the model verification policy;
   - who holds the guardian and emergency keys;
   - whether to cap total value locked at launch.
10. **Agent distribution.** The Solana Agent Kit plugin, the CUSP MCP server, the agent skill and `llms.txt` run
    against the local stack today. Publishing them needs a public HTTPS gateway on mainnet. The steps:
    - submit the pay-skills listing once its `service_url` is real and the endpoint answers a mainnet 402;
    - propose the Solana MCP source entry upstream;
    - publish the Agent Kit plugin.

    See [solana-ai.md](solana-ai.md), which also covers how CUSP uses each solana.ai component.

### Known limitations to state in the audit scope

- **Halts stop block clocks only up to a cap.** A pause or freeze stops every block's clock, so deadlines move out by
  the halt, but by at most `max_clock_stop_secs` (7 days by default) per block. A halt longer than that eats into
  windows and grace periods again; a renewal past the cap needs a deliberate decision.
- **The default-economics guarantee has an exception.** With the P-17 parameters a full default costs the provider at
  least the margin, except on a block cleared with a `bond_shortfall` (the provider lacked the free bond to lock in
  full). Alert on it and consider refusing such providers off chain.
- **The attestor is trusted** within the caps above. A compromised attestor can report false misses up to the unserved
  balance of live channels, understate availability (moving expired-claim escrow from the provider to the claim
  holders), and distort Score. The emergency key removes it at once; the admin appoints a new one with `set_role`.
- **Bid-slot griefing** is limited by 64 slots and the minimum deposit, not eliminated. Someone with 64 × the minimum
  deposit can still fill one block's book for the length of its auction (the deposits come back after it).
- **Claim mints are not closed** (see "Rent" above).
- **No hardware attestation** of provider machines; spot checks are the model-substitution defence.
- **The program is upgradeable** by the multisig. That is the recovery path for bugs, and it is also a trust
  assumption users should know about until upgrades are time-locked or the program is frozen.

## Launch checklist

Each step needs the person named in the launch record. Nothing in this repository runs these steps on its own.

**Before deployment**

1. [ ] The audit is complete. Every finding is fixed or accepted in writing, and the fixes are re-reviewed. Code is
   frozen at a tagged commit.
2. [ ] All tests pass at that commit: `protocol/scripts/test.sh`, `(cd sdk && npm test)`, `(cd gateway && npm test)`
   and `scripts/e2e.sh`.
3. [ ] Key ceremony done (see "What remains" item 3). The mainnet program id is in `lib.rs`'s
   `#[cfg(feature = "mainnet")] declare_id!` and committed. The launch record lists every public key.
4. [ ] The Squads multisig is created, members and threshold are confirmed, and every governance action has been
   rehearsed.
5. [ ] Verifiable build of the tagged commit with `--features mainnet`. Hash recorded.
6. [ ] Gateway, attestor, keepers, indexer and alerting are deployed against mainnet in read-only mode
   (`--cluster mainnet-beta --program-id <id>`) and are waiting for the program.

**Deployment (one sitting)**

7. [ ] Deploy with the deployer key:

   ```
   CUSP_ALLOW_PUBLIC_CLUSTER=1 scripts/deploy.sh program --url <mainnet rpc> --keypair <deployer> \
     --program-keypair <mainnet program keypair> --so <verified cusp.so>
   ```

   The script refuses the localnet program id and any binary that was not built for the program id. It also
   refuses a localnet build.
8. [ ] At once, with the same deployer key, initialize the config. The settlement mint is mainnet USDC, `admin` is
   the Squads vault, and the roles are the guardian, attestor, fee recipient and emergency key from the launch record:

   ```ts
   initConfig({ usdcMint: MAINNET_USDC_MINT, admin: squadsVault, roles, params })
   ```

   Because only the upgrade authority can call `init_config`, nobody can front-run this step.
9. [ ] Hand the upgrade authority to the vault:

   ```
   CUSP_ALLOW_PUBLIC_CLUSTER=1 scripts/deploy.sh set-upgrade-authority --url <mainnet rpc> \
     --authority <deployer> --new-authority <squads vault> --program-id <id>
   ```

   The script reads the result back from the chain.
10. [ ] Verify on chain:
    - `programUpgradeAuthority()` is the vault;
    - `getConfig()` shows the expected admin, guardian, attestor, fee recipient, emergency key, USDC mint and
      parameters, and `paused` and `frozen` are false;
    - the deployed bytes match the verifiable build hash.

    Then retire the deployer key.

**Before opening to users**

11. [ ] Through Squads, set any launch limits governance chose, and verify the first model routes (`verify_model`).
12. [ ] Run a pause drill on mainnet: the guardian pauses, a second guardian pause is refused, and the vault
    unpauses through Squads.
13. [ ] Run one small live cycle with the team's own funds. Make sure every keeper and alert fires:
    - register and bond a provider;
    - list a small block, bid, clear and redeem through the gateway;
    - settle, sweep fees, claim refunds and developer fees, withdraw the treasury to the fee recipient, and close the
      block.
14. [ ] Publish the program id, the verification hash, the multisig address and its members' policy, the audit
    reports and the bug bounty.
15. [ ] Open to providers and buyers. Watch the alerts closely through the first block's settlement.
