# CUSP program v2

The Solana program behind CUSP, an open marketplace for AI inference. It lives in `protocol/programs/cusp` (Anchor
1.2). The contract it implements is [spec.md](spec.md) section 8; this page explains how to build and test it and
what each piece does.

**Status: devnet only.** Nothing here runs on mainnet or moves real money.

## What the program does and does not do

The program is **off the per-request path**. A request never touches it. Requests are paid over the Solana
Foundation payment-channels program (spec section 7), and receipts are signed and checked off chain.

It holds:

- **identity and stake**: providers register themselves with a stake, with no listing process;
- **receipt keys**: one account per node key, so a key can sign for only one provider;
- **posted prices**: one versioned offer per provider and model build;
- **evidence roots**: hourly receipt roots, daily usage roots and daily score roots;
- **scores**: anyone can copy a provider's daily score into its stats account with a Merkle proof;
- **developer money**: a vault per model build that collects the developer share, with claims, withdrawals and a
  sweep of unclaimed funds into an open-weights pool.

It does **not** decide whether a model ran. Named verifiers check that off chain (spec section 6) and post roots
here. The program checks signatures on roles and Merkle proofs against posted roots.

## Build and test

```
protocol/scripts/build.sh   # anchor build; copies the IDL and TS types into sdk/src/program/idl
protocol/scripts/test.sh    # builds when needed, then the LiteSVM suite (no validator)
```

The suite covers registration and under-stake refusal, receipt-key uniqueness, offer versioning, unbonding timing,
pause semantics, anchors and roles, valid and forged score proofs, the claim lifecycle (attest, challenge, resolve,
finalize, withdraw), the sweep window, the pool and `fund_dev_vaults` totals. `tests/vectors.rs` checks the score
formula, leaf bytes, Merkle roots and proofs against the vectors the verifier generates
(`verifier/test/score-vectors.json`), and posts those proofs to the program.

The release profile builds for size (`opt-level = "z"`), because program rent is paid per byte. The program is
about 480 KB.

## Accounts

A provider is identified by its **authority**, the wallet that registered it, in every seed and leaf. That is the
`provider` field of receipt v1. Integers are little-endian.

| Account | Seeds | Holds |
|---|---|---|
| `Config` | `"config"` | Admin, pending admin, roles (operator, three attestor slots, claim verifier, pauser), USDC mint, `fee_bps`, `dev_share_bps`, `max_royalty_bps`, `min_stake`, `unbonding_secs`, `claim_window_secs`, `unclaimed_sweep_secs`, paused, counters |
| `OpenWeightsPool` | `"pool"`, USDC at `"pool_usdc"` (`"pool_usdc", mint` after `set_usdc_mint`) | Unclaimed developer funds swept in, and what was paid out |
| `ModelEntry` | `"model", manifest_root` | Slug, Hugging Face repo and commit, weights root, licence class, quantization, base manifest, the claim |
| `DevVault` | `"devvault", manifest_root`, USDC at `"devvault_usdc", manifest_root` | Accrued, withdrawn, swept, an accrual ring for the sweep, last funded epochs |
| `Provider` | `"provider", authority`, stake at `"stake", authority` | Name, node manifest URI and hash, status and reason, stake, unbonding, 8004 asset, leg-2 channel |
| `ReceiptKey` | `"rkey", key` | The provider authority it signs for |
| `Offer` | `"offer", authority, manifest_root` | Prices per 1M input, output and cached tokens, context, max output, quantization, flags, version, active |
| `EpochAnchor` | `"anchor", kind u8, epoch u64` | Root, leaf-file hash, URI, count, poster, posted time, total funded against it (usage) |
| `ProviderModelStats` | `"stats", authority, manifest_root` | Latest score and its components, effective count, epoch, last fault epoch |

Vaults are SPL token accounts owned by their PDA, so only the program moves their USDC.

## Instructions

| Group | Instruction | Who signs | Notes |
|---|---|---|---|
| Governance | `init_config` | the program's upgrade authority | Also creates the pool. Reads the ProgramData account by hand |
| | `update_config`, `set_role`, `propose_admin` | admin | `set_role` takes a slot (0 to 2) for attestors |
| | `accept_admin` | the proposed admin | Two-step handover |
| | `set_usdc_mint` | admin | Only while no provider, model or pool money exists. Opens the pool vault for the new mint |
| | `set_paused` | admin or pauser to pause; admin to unpause | |
| Models | `register_model` | anyone (pays rent) | Opens the model's developer vault at the same time |
| | `correct_model` | claim verifier | Rewrites slug, repo, commit, licence, quantization or base of a squatted entry; never the root, vault or claim |
| | `attest_model_claim` | claim verifier | Opens the challenge window |
| | `challenge_model_claim` | anyone, inside the window | Publishes evidence off chain, its hash here |
| | `resolve_model_claim` | admin | Upholds (claimed) or rejects (back to unclaimed) |
| | `finalize_model_claim` | anyone, after the window | |
| | `set_royalty` | claimed payout | 0 to `max_royalty_bps` |
| | `withdraw_royalty` | claimed payout | To any USDC account |
| | `sweep_unclaimed` | anyone | Moves accruals at least `unclaimed_sweep_secs` old into the pool |
| Providers | `register_provider` | provider | Stake at least `min_stake`. Send `add_receipt_key` in the same transaction |
| | `add_receipt_key` | provider **and** the receipt key | The key signs so nobody can squat a node's public key. At most 8 |
| | `remove_receipt_key`, `update_provider` | provider | |
| | `add_stake`, `request_unstake`, `withdraw_stake` | provider | Withdrawal after `unbonding_secs`. Falling below the minimum means `Exiting` |
| | `set_provider_status` | attestor | Registered, Probation, Active or Suspended, with a reason hash |
| | `set_leg2_channel` | operator | Records the CUSP-funded channel that pays the provider |
| Offers | `upsert_offer` | provider | Needs a registered model. Every change bumps the version |
| | `close_offer` | provider | Bumps the version too, so a number is never reused |
| Evidence | `anchor_epoch` | operator (receipts, usage) or attestor (score) | Only after the epoch has ended. Immutable |
| | `post_score` | anyone | Merkle proof against the score root; only newer epochs replace older ones |
| Developer money | `fund_dev_vaults` | operator | Against an anchored usage root; entries must sum to the declared total; each vault once per epoch |
| | `distribute_pool` | operator | Pays claimed models out of the pool, against a usage root |

**Epochs.** Receipt anchors use the unix hour (`floor(t / 3600)`); usage and score anchors use the unix day
(`floor(t / 86400)`).

**Pause.** While paused, nothing new comes in: no new providers, keys, stake, offers, models, claims, funding,
withdrawals of royalties or sweeps. Exits and evidence keep working: unstaking and withdrawing stake, closing offers,
removing keys, status changes, anchors and score posts.

**Sweep.** Each developer vault keeps a ring of 13 buckets, each `ceil(unclaimed_sweep_secs / 12)` long. A bucket
counts as aged only when every accrual in it is at least `unclaimed_sweep_secs` old. `sweep_unclaimed` moves aged
funds of an **unclaimed** model into the pool. A pending or challenged claim stops it, and a claimed model is never
swept.

## Evidence trees

Leaves are `sha256(0x00 ‖ leaf bytes)` and nodes are `sha256(0x01 ‖ min(a, b) ‖ max(a, b))`. Builders sort the leaf
hashes ascending and drop duplicates, pair neighbours left to right and carry an odd last node up unchanged. A proof
is the list of sibling hashes from the leaf up. The program only folds proofs, so it accepts any correctly built
tree.

| Leaf | Bytes |
|---|---|
| score | `"cusp.score.v1" ‖ provider (32) ‖ manifest_root (32) ‖ epoch u64 ‖ score_bps u16 ‖ r u16 ‖ v u16 ‖ l u16 ‖ t u16 ‖ n u32` |
| receipt | `"cusp.rcpt.v1" ‖ receiptHash (32)` |
| usage | `"cusp.usage.v1" ‖ manifest_root (32) ‖ epoch u64 ‖ amount u64` |

`programs/cusp/src/score.rs` is the score formula of spec section 9 in Rust, so anyone can recompute a posted leaf.
It is not part of the deployed program.

## Devnet parameters

| Parameter | Devnet | Mainnet (planned) |
|---|---|---|
| `fee_bps` | 200 | 200 |
| `dev_share_bps` | 100 | 100 |
| `max_royalty_bps` | 1,000 | 1,000 |
| `min_stake` | 10 USDC | 100 USDC |
| `unbonding_secs` | 7 days | 14 days |
| `claim_window_secs` | 7 days | 14 days |
| `unclaimed_sweep_secs` | 30 days | 12 months |
| settlement mint | CUSP test USDC `2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum` | Circle USDC |

## Keys

The program id is `84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE`. Its keypair is not in the repository
(`protocol/keys/README.md`). The mainnet id comes from a separate key ceremony
([mainnet-readiness.md](mainnet-readiness.md)).
