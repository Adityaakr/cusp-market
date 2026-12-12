# Spot lane on Solana Foundation payment channels

CUSP's spot lane takes buyer payments through the Solana Foundation payment-channels program, `CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX`. This is the audited channel program that x402 `upto` and MPP `session` settle on. CUSP does not deploy its own channel program for spot.

| Path | What it is |
|---|---|
| `sdk/src/payment-channels.ts` (`@cusp/sdk/payment-channels`) | Client: account decoding (the fixed 256-byte `Channel`), every instruction (`open`, `topUp`, `settle`, `settleAndSeal`, `requestClose`, `seal`, `withdrawPayer`, `distribute`), the 50-byte voucher and its Ed25519 precompile instruction, the splits hash. Follows the program's own docs and the Pinocchio source at commit ab36e9b |
| `gateway/src/spot/admission.ts` | The admission check the gateway runs before metering on a channel |
| `gateway/src/spot/settler.ts` | Keeps the best voucher per channel; settles on a threshold or a time ceiling; answers `requestClose` with `settleAndSeal` and `distribute` |
| `gateway/src/spot/harness.ts`, `scripts/sf-channels.sh` | The localnet harness |
| `gateway/src/spot/front-door.ts`, `x402-upto.ts`, `mpp-session.ts`, `scripts/sf-front-door.sh` | The 402 front door (x402 `upto`, MPP `session`) and its localnet e2e; see `docs/solana-ai.md` |

## Why admission exists

The program lets the payer choose the payee, the splits, the grace period, the voucher signer and the mint freely. A channel's existence therefore proves nothing. A buyer can route the payee's share back to itself with splits. A buyer can also open with a 1 s grace and take the deposit back (`requestClose` → `seal` → `withdrawPayer`) before CUSP settles. The gateway meters nothing on a channel until its on-chain account passes `admitChannel`. The payee must be the K1 payee. Splits must be empty, the grace period must meet a minimum, the mint must be USDC, and the voucher signer must be the session key on file, with an optional minimum deposit. Who the payee is remains the open K1 decision, so the payee is a policy input. The settler signs `settleAndSeal` through a `PayeeSigner` seam for the same reason: a key works for K1 options a and c, while a clearing PDA (option b) would need CPI from CUSP's program, which is not built yet (P-12).

## Harness

`scripts/sf-channels.sh` runs a throwaway local validator with **the exact binary live on mainnet**. It is read once with `solana program dump`, a read-only call, and its SHA-256 is pinned in the SDK (66,240 bytes, `e85f751c…`). If the Foundation upgrades the program, the pin fails until someone reviews the upgrade. USDC is a local mint placed at the mainnet USDC address. Nothing is sent to mainnet.

The last run passed 22 of 22 checks:

- **Admitted channel:** a threshold settle advances the watermark to the best voucher. A forged voucher is refused by the settler and by the program (`VoucherSignerMismatch`). With a 24 h grace, the buyer cannot seal early. On `requestClose`, the settler alerts, seals with its best voucher and distributes. The payee receives every vouchered micro-dollar (3.10 USDC), and the buyer gets the rest of the 10 USDC deposit (6.90).
- **Refusals, with the loss each one prevents, shown on the real program:**
  - Self-splits: of 5.00 USDC settled, the payee would get 0.05 and the buyer 4.95.
  - A 1 s grace: the buyer recovers the full 10.00 USDC, and the 4.00 USDC the settler held vouchers for is lost.
  - A wrong payee, a look-alike 6-decimal mint, and an unregistered voucher signer.

## What mainnet channels look like

A read-only `getProgramAccounts` on 2026-12-12 (context slot 480,335,813) returned **219 channels**. Four of them are the SDK test fixture (`sdk/test/fixtures/mainnet-payment-channels.json`).

| | Channels |
|---|---|
| Grace 900 s | 162 |
| Grace 3,600 s | 37 |
| Grace 86,400 s | 19 |
| Grace 172,800 s | 1 |
| Non-empty splits | 211 |
| USDC | 176 |

Most existing channels use splits and a 15-minute grace. If CUSP requires empty splits and a long grace, wallets and agents that already open x402/MPP channels will open channels CUSP refuses. That cost belongs in the K1 discussion: admission could accept splits whose recipients are all on an allow-list, and a short grace if the settler's ceiling is shorter than the grace.

That relaxation now exists as the `standard` admission mode (`CUSP_SPOT_ADMISSION`, the K1 switch). Measured on this snapshot, `strict` admits 0 channel shapes and `standard` 147 of 219. The localnet proof shows every loss case above still refused under `standard`. Both are in `docs/solana-ai.md`, together with the 402 front door that lets x402 and MPP clients pay without a CUSP account.
