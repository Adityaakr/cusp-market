# Mainnet readiness

Where CUSP stands against a mainnet launch: what launches, how the mainnet build differs from devnet, what still has to
happen, and the launch checklist.

**Status.** CUSP runs on Solana devnet: program v2 (`84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE`), the gateway at
api.cusp.fi, the site and app at cusp.fi, and `cusp-node` releases. It is not audited. No mainnet program key exists, no
mainnet transaction has been sent, and no real funds are used. Every step below needs the people named in the launch
record; nothing in this repository runs them on its own.

## What launches

| Part | What it is | Code |
|---|---|---|
| CUSP program v2 | Model registry and claims, provider registry and stake, receipt keys, offers (prices), epoch anchors (receipt, usage and score roots), model-developer vaults | `protocol/programs/cusp` |
| Payment channels | The Solana Foundation's payment channels program, unchanged. Leg 1: buyer to CUSP (MPP sessions, x402 batch, session mode). Leg 2: CUSP to each provider | upstream, `api/src/payments/channels.ts` |
| Gateway | Routing, receipts and countersignatures, credits, x402 and MPP front door, leg-2 payouts, chain sync, anchors | `api/` (Cloudflare Worker, Durable Objects, D1) |
| Verifier | Admission suite, canaries, token recount, score | `verifier/` (runs off the Worker) |
| Node | `cusp-node`, signed releases and the container image | `node/` |

## How the mainnet build differs

Build with `protocol/scripts/build.sh --mainnet` (or `anchor build --verifiable -- --features mainnet`). The `mainnet`
feature changes four things:

- **Program id.** `#[cfg(feature = "mainnet")] declare_id!` in `lib.rs` is a placeholder (`1111…`). The build refuses to
  run until it holds the mainnet program key from the key ceremony, and until security.txt is filled in.
- **Settlement mint.** `check_usdc_mint` accepts only mainnet USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) with
  6 decimals. `init_config` and `set_usdc_mint` use it.
- **Stake mints.** `allow_stake_mint` runs the same check, so on mainnet USDC is the only stake mint. Devnet's second
  stake mint, Circle's devnet USDC, has no mainnet counterpart.
- **Changing the mint.** `set_usdc_mint` works only while no provider, model or pool balance exists.

`init_config` can only be called by the program's upgrade authority, read from its ProgramData account, so nobody can
front-run the configuration after deployment.

The gateway's mainnet configuration (`api/wrangler.jsonc` vars and Worker secrets):

- `CLUSTER=mainnet-beta`;
- `PAYMENT_MINTS` and `LEG2_MINT` set to mainnet USDC only;
- the faucet and starter credits off (`FAUCET_MICRO=0`, `STARTER_CREDIT_MICRO=0`);
- a mainnet RPC as `SOLANA_RPC_URL`;
- new signing keys for the gateway, router (leg-2 vouchers), treasury and lifecycle fee payer.

## Roles on chain

| Role | Field | Can | Mainnet holder |
|---|---|---|---|
| Admin | `admin` (two-step: `propose_admin`, `accept_admin`) | `update_config` (fees within guard rails), `set_role`, `set_usdc_mint`, `allow_stake_mint`, `disallow_stake_mint`, unpause | Squads vault |
| Pauser | `pauser` | Pause only; the admin unpauses | A fast key or small multisig |
| Operator | `operator` | Post receipt and usage roots (`anchor_epoch`), record leg-2 channels (`set_leg2_channel`), fund developer vaults, distribute the pool | The gateway's operator key |
| Attestors (3) | `attestors` | Post score roots, set provider status (probation, active, suspended) | Verifier keys |
| Claim verifier | `claim_verifier` | Attest model claims | A separate key |
| Upgrade authority | ProgramData | Upgrade the program | Squads vault, ideally time-locked |

Guard rails in the program: `fee_bps` and the royalty cap at most 20%, durations at most 400 days, at most 8 receipt
keys per provider, and checked arithmetic throughout.

## What remains before a real launch

1. **External audit.** Scope: program v2, the gateway's settlement code (leg 1, leg 2, credit deposits, the x402 and
   MPP front door), and the receipt and voucher formats in `sdk/`. Freeze at a tagged commit and review the fixes. A
   public bug bounty follows.
2. **Squads multisig and key ceremony.**
   - Generate the mainnet program key, the pauser, operator, attestor and claim-verifier keys, and the gateway's
     signing keys.
   - The Squads vault becomes admin and upgrade authority.
   - Rehearse every admin action through Squads first: `update_config`, `set_role`, pause and unpause,
     `allow_stake_mint`, propose and accept admin, upgrade.
   - Record every public key in a signed launch record.
3. **Gateway key custody.** Today the gateway, router, treasury and lifecycle keys are Worker secrets. With real USDC:
   - a small hot treasury refilled from cold storage;
   - per-channel deposit caps (`maxDepositMicro`, 20 USDC by default);
   - rotation runbooks;
   - ideally KMS or HSM signing.
4. **Verifiable build.** Publish the commit and the `cusp.so` hash, and check the deployed bytes against it (for example
   with `solana-verify`).
5. **Verification trust.** Admission, canaries and score come from verifier keys the operator runs. Decide on staked or
   independent verifiers before stake changes depend on them.
6. **Operations.** Paid mainnet RPC, Cloudflare Workers paid plan, D1 backups, uptime monitoring and paging, and alerts
   on fee-payer and treasury balances.
7. **Monitoring.** Index program events and alert on any of these:
   - governance: `ConfigUpdated`, `RoleSet`, `AdminProposed`, `AdminAccepted`, `UsdcMintSet`, `StakeMintSet`;
   - `PauseSet`;
   - `ProviderStatusSet` suspensions;
   - failed settlements;
   - a program upgrade.
8. **Runbooks.** Pause and unpause, a compromised operator, attestor or router key, a stuck payout channel, an
   emergency upgrade.
9. **Decisions for the owner.**
   - Launch fees (`fee_bps`, `dev_share_bps`, the royalty cap), the minimum stake and the unbonding period.
   - The session credit and refund policy for x402 and MPP.
   - Whether to cap total value at launch.
   - Terms of service, and legal review of payouts.
10. **Agent distribution.** The MCP server, the pay-skills listing and the Agent Kit plugin are listed once a mainnet
    endpoint answers a 402. See [solana-ai.md](solana-ai.md).

## Known limits to state in the audit scope

- **Operator and attestors are trusted** within their roles. A compromised operator can post wrong anchors or record a
  wrong leg-2 channel. A compromised attestor can suspend providers or post a wrong score. The admin replaces either
  with `set_role`.
- **Stake is not slashed automatically.** Admission and audits change status and routing; stake is the provider's bond
  of identity and cost of exit (unbonding period).
- **Receipts prove what a node signed,** not what ran on its GPU. No hardware attestation exists. Canaries, token
  recounts and re-execution are the defence against model substitution.
- **The program is upgradeable** by the multisig. That is the recovery path for bugs, and also a trust assumption until
  upgrades are time-locked.
- **The retired v1 program keypair** is in public git history (7JkpSxtF…). Never use it on any cluster.

## Launch checklist

**Before deployment**

1. [ ] The audit is complete; every finding is fixed or accepted in writing; the code is frozen at a tag.
2. [ ] All tests pass at that tag: `protocol/scripts/test.sh`, `(cd sdk && npm test)`, `(cd api && npm test && npm run
   e2e:local)`, `(cd node && npm test)`, `(cd verifier && npm test)`.
3. [ ] Key ceremony done; the mainnet program id is in `lib.rs` and security.txt is filled in; the launch record lists
   every public key.
4. [ ] The Squads multisig is created, and every admin action has been rehearsed.
5. [ ] Verifiable build of the tag with `--features mainnet`; hash recorded.
6. [ ] A mainnet gateway is deployed read-only (`CLUSTER=mainnet-beta`, the new program id), with chain sync, anchors,
   payouts and alerts waiting for the program.

**Deployment (one sitting)**

7. [ ] Deploy the verified `cusp.so` with the deployer key.
8. [ ] At once, `init_config` with mainnet USDC, the Squads vault as admin, and the roles and parameters from the launch
   record.
9. [ ] Hand the upgrade authority to the vault, and read it back from the chain.
10. [ ] Verify on chain:
    - `getConfig()` shows the admin, operator, attestors, claim verifier, pauser, USDC mint and parameters, and
      `paused` is false;
    - the deployed bytes match the hash.

    Then retire the deployer key.

**Before opening to users**

11. [ ] Register the catalogue models and the first providers' stakes and offers.
12. [ ] Pause drill: the pauser pauses, the vault unpauses through Squads.
13. [ ] One small live cycle with the team's own USDC:
    - a buyer pays by credits, x402 and an MPP session;
    - a provider serves, settles and withdraws;
    - the operator anchors an epoch;
    - developer vaults are funded.
14. [ ] Publish the program id, the build hash, the multisig and its policy, the audit reports and the bug bounty.
15. [ ] Open to providers and buyers, and watch the alerts through the first day.
