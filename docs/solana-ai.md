# CUSP and the Solana AI payment stack

This file collects CUSP's integration work with the Solana AI payment stack: x402, MPP, the Solana Foundation payment-channels program and the `pay` tooling. Each workstream keeps its own section with what was built, the versions it was checked against, and the evidence.

## 402 front door and the K1 admission switch (plan items 1 and 2)

### What was built

**Item 1, the 402 front door** (`gateway/src/spot/front-door.ts`). A client with no CUSP account and no open channel sends an ordinary chat completion. CUSP answers `402 Payment Required` with two offers, both settling on the Foundation payment-channels program `CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX`:

- **MPP `session`** (`WWW-Authenticate: Payment ... method="solana", intent="session"`), operator-signed. The client opens one channel and makes many calls, each authenticated by a reusable payer-signed bearer proof. CUSP meters every response, its operator key signs the cumulative voucher, and the existing spot settler (`settler.ts`) holds and settles it. `close` runs `settleAndSeal` and `distribute` in one transaction. Code: `mpp-session.ts`.
- **x402 v2 `upto`** (`PAYMENT-REQUIRED`), self-facilitated. One channel per call. CUSP's K1 payee key is the `feePayer` (fee and rent sponsor, and the zero-share payee seat), CUSP's operator key is the `receiverAuthorizer`, and `payTo` is CUSP's payout. The ceiling is the request's prompt tokens plus `max_tokens`, at the per-token price. After serving, CUSP signs a voucher for the metered amount and closes the channel before the response goes out (`settleAndSeal` + `distribute`). The `PAYMENT-RESPONSE` names that transaction. Code: `x402-upto.ts`.

Before CUSP adds its fee-payer signature, the client-built `open` transaction is checked statically (`wire.ts`, following the x402 `upto` SVM acceptance rules):

- an optional compute-budget prefix, then exactly one canonical `open` with its 14 accounts, then a Memo/Lighthouse suffix;
- no lookup tables;
- exactly {payer, fee payer} as signers, with a valid payer signature;
- the fee payer used nowhere but its own seats;
- PDA, ATAs, program and event authority re-derived.

Every term is then compared with CUSP's own challenge. After the open confirms, the channel goes through spot admission. A channel that fails admission is closed at once with nothing settled, so the deposit goes back.

The gateway gets the front door behind `CUSP_SPOT_FRONT_DOOR=1` (see `frontDoorFromEnv`). With it on, a request with no `x-cusp-buyer` header gets the 402 instead of `401 cusp_buyer_required`. Requests from CUSP accounts are unchanged.

**Item 2, the K1 admission switch** (`gateway/src/spot/admission.ts`). `CUSP_SPOT_ADMISSION` selects the mode, and the switch is labelled as the K1 decision:

| | `strict` (default) | `standard` |
|---|---|---|
| Grace | at least 24 h | at least `CUSP_SPOT_SETTLE_CEILING_SECS` + `CUSP_SPOT_GRACE_MARGIN_SECS` (600 + 120 = 720 s, so the usual 900 s passes) |
| Splits | none | allowed when the preimage (read from the client's open) hashes to the on-chain `distribution_hash`, every recipient is CUSP's payout or on `CUSP_SPOT_ALLOWED_SPLITS`, and CUSP's share is at least `CUSP_SPOT_MIN_PAYOUT_BPS` (9500) |
| Payee, mint, signer, program, status | as before | as before |
| Offers at the front door | MPP only (24 h grace, no splits); an x402 `upto` channel always commits to splits | MPP (900 s grace) and x402 `upto` |

`assertSettlerFitsPolicy` refuses to start a settler whose unsettled-age ceiling plus tick exceeds the configured settle ceiling. The grace floor is therefore always longer than the settler's worst-case reaction. `standard` mode also needs the splits preimage; the account stores only its hash, so a channel whose preimage was not supplied is refused (`splits_unverified`).

### Evidence

All of it runs on a throwaway local validator loaded with the exact mainnet binary of the program (66,240 bytes, sha256 `e85f751c…`, pinned in the SDK). USDC is a local mint at the mainnet USDC address. Nothing was sent to mainnet. Reproduce with `scripts/sf-front-door.sh` (needs `CUSP_PAY_BIN`).

**Standard mode against the real program**: 24 of 24 checks (`docs/measurements/standard-mode-localnet.json`).

- The x402 `upto` shape is admitted (zero-share payee seat, 100% to payTo, 900 s grace). During the grace the buyer cannot seal (program error 2201). The settler answers the buyer's `requestClose` on its next tick. `distribute` pays the vouchered 2.30 USDC to payTo and refunds 7.70, and the payee seat gets nothing.
- The MPP shape with a 1% allow-listed fee is admitted. A cooperative close of a 4.00 USDC voucher pays the payee 3.96, the fee account 0.04, and refunds 6.00.
- Every loss case of `docs/spot-payment-channels.md` stays refused, and the loss is shown on chain:
  - self-splits (refused as `split_recipient_not_allowed` and `payee_share_too_low`; without the refusal, of 5.00 settled the payee gets 0.05 and the buyer 4.95);
  - a 1 s grace (`grace_too_short`; the buyer recovers the full 10.00 over a 4.00 voucher, and the settler reports the 4.00 lost);
  - a wrong payee, a look-alike mint, and an unregistered signer.
- The cases the relaxation opens are refused too: a 719 s grace, a 6% fee to an allow-listed account (94% < 95%), a preimage that does not match the hash, and splits with no preimage.

**The front door with reference clients**: 31 of 31 checks (`docs/measurements/front-door-localnet.json`).

| Client | Result |
|---|---|
| A bare request | 402 with both challenges in `standard`; MPP only, 24 h grace, no splits in `strict` |
| `pay --x402 curl` | 200 with the completion and a `PAYMENT-RESPONSE`. payTo got exactly the metered 0.00175 USDC, the client paid exactly that, and the channel was DISTRIBUTED before the response |
| `pay --mpp curl`, standard and strict | 200 with a `Payment-Receipt`. The channel is open with payee = CUSP and a 900 s / 86,400 s grace. A cooperative close pays the payee exactly the metered amount and refunds the rest of the 1 USDC deposit |
| `@x402/fetch` + `@x402/svm` `UptoSvmScheme` | 200. payTo got exactly the metered amount |
| CUSP's own MPP session client | open, `use` ×2 (the receipt's cumulative equals the metered total), close (payee gets every metered micro-dollar). After close the proof no longer buys service |
| Overpay | an x402 authorization for 3× the request's ceiling: 402 `invalid_upto_svm_amount_mismatch`, nothing signed, no money moved |
| Forged | refused, no money moved: an open altered after the payer signed (`bad_payer_signature`), splits paying the client back, a 1 s withdraw delay, a bearer proof from another key, a forged proof signature, and a challenge CUSP never issued (HMAC mismatch, `invalid-challenge`) |
| Replay | the same `PAYMENT-SIGNATURE` (`invalid_upto_svm_channel_already_open`) and the same MPP open (`already open`): refused, balances unchanged |

Unit tests: `gateway/test/admission-modes.test.ts` (9) and `gateway/test/front-door.test.ts` (10) run without a validator.

**How many mainnet channels each mode would admit** (`gateway/src/spot/admission-snapshot.ts`, results in `docs/measurements/admission-modes-mainnet.json`). The input is the 219-channel read-only snapshot of 2026-12-12 (slot 480,335,813). All 20 distinct non-empty splits preimages were read back from the channels' `open` transactions with read-only RPC (cached in `docs/measurements/admission-modes-mainnet-preimages.json`).

- **Literally, both modes admit 0.** None of these channels names CUSP as payee.
- **By shape**, with CUSP put in the seats a server holds (the payee seat and the largest share) and every other recipient treated as allow-listed:

| | All 219 | Open (217) |
|---|---|---|
| `strict` | **0** (211 have splits, 199 have grace under 24 h, 43 are not USDC) | 0 |
| `standard` | **147** | 147 |

The 72 that `standard` refuses: 43 are not USDC, 27 give 13% to a second party (above the 5% floor), and 2 are not open. Every channel has a grace of at least 900 s, so the grace floor refuses none. 148 are the x402 `upto` shape (one split, 100% to payTo), and 139 of those are USDC and open.

### Decisions and caveats

- **K1 framing.** `strict` stays the default. `standard` is what makes CUSP reachable from today's wallets and agents: on the snapshot it moves from 0 to 147 of 219 channel shapes. In exchange, the grace floor becomes the settler's ceiling plus a margin rather than 24 h, and splits are allowed within the allow-list and payout floor. Choosing between them is the K1 call and is not made here.
- **Localnet network id.** The reference clients resolve only the mainnet/devnet/testnet CAIP-2 ids. On localnet the x402 offer therefore names devnet (`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`) while the client's RPC points at the local validator: `PAY_RPC_URL` for pay, `rpcUrl` for `UptoSvmScheme`. pay-kit's own sandbox does the same. The TS client also needs USDC's mainnet address opted into `spendControls.allowedAssets` under that id. On mainnet the offer names mainnet, and USDC is a default asset there. MPP has a `localnet` network value and needs no workaround. Do not use pay's `--local` or `--sandbox` here: they expect Surfpool.
- **The MPP TS reference client is not exercised.** `@solana/pay-kit` 0.15.1's `client.fetch` refuses session challenges, and its session fetch is not exported. `@solana/mpp` 0.7.0 is deprecated. `pay curl` (Rust pay-kit) is the MPP reference here.
- **Operator-signed sessions only.** Client-signed MPP sessions (`voucherSigner: "client"`) are not offered: pay serves the open request without a voucher in that mode.
- **Not built:** `topUp`, idle-timeout sweeps of open sessions, and persistence of sessions and the x402 duplicate-settlement cache across a gateway restart. A restart loses the in-memory session map. Channels stay safe because the settler still answers a `requestClose` within the grace, but clients must open a new session.

### Versions relied on

| What | Version |
|---|---|
| Payment-channels program | source commit `ab36e9b`; mainnet binary sha256 `e85f751cc886752d63d054c365bdd747d996f22dd48c30f3f1060532b2b25e17` |
| x402 spec (`specs/schemes/upto/scheme_upto_svm.md`) | x402-foundation/x402 `5a74911` |
| MPP specs (`draft-httpauth-payment-01`, `draft-solana-session-00`) | solana-foundation/mpp-specs `a938bfd` |
| pay CLI | solana-foundation/pay `pay-v0.30.0` (`2e830ecc8661e7cbf779057e8d75396c08447acd`), release binary `pay-aarch64-apple-darwin.tar.gz` sha256 `3da4050ee4dde26a86ef6981a440b0beb24b7d379ba77010fab799a11d470c29`; it builds on pay-kit `4878dbb6d94d0f6a5ea8117920823d75f97e3454` |
| x402 TS client | `@x402/fetch`, `@x402/svm`, `@x402/core` 2.34.0; `@solana/kit` 8.6.0 |
