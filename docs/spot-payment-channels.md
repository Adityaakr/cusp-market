# Payments on Solana Foundation payment channels

CUSP takes and makes every payment through the Solana Foundation payment-channels program, `CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX`, unchanged. This is the audited program that x402 and MPP settle on. CUSP is a hub with two legs (docs/spec.md section 7):

- **Leg 1, buyer → CUSP.** One channel per buyer. Payee = the lifecycle key at 0% share, one distribution entry of 10000 bps to the settlement vault, grace 3600 s. The voucher signer is CUSP's operator key (API-key mode, MPP session) or the buyer's own key (session mode, x402 batch-settlement).
- **Leg 2, CUSP → provider.** One CUSP-funded channel per provider. Payer = treasury, payee = the provider authority (100%), voucher signer = the router key, grace 86400 s. After every checked response the router key signs the provider's next cumulative voucher. The provider settles and distributes whenever it likes, since both instructions are permissionless.

Money is micro-USDC: bigint inside the engine, decimal strings on the wire. On devnet and localnet the mint is a CUSP test mint (6 decimals, no freeze authority), never real USDC.

## Code

Everything lives in `api/src/payments` and runs in a Cloudflare Worker: fetch RPC, no web3.js, and Durable Objects for state.

| File | What it does |
|---|---|
| `channels.ts`, `solana.ts` | The program's accounts and instructions (open, settle ×4 with the Ed25519 precompile, settle_and_seal, request_close, top_up, distribute, withdraw_payer), the 50-byte voucher, a Workers-safe transaction builder, decoder and co-signer, and a JSON-RPC client that retries rate limits |
| `channel-session.ts` (in `ledger.ts`'s `AccountLedger`) | One per account or session channel: starter credits, holds, captures, operator vouchers, buyer vouchers. Concurrent requests cannot overspend, and a capture replays instead of charging twice |
| `provider-ledger.ts` (in `ProviderLedger`) | One per provider: what CUSP owes, what is withheld after a failed check, and the router-key vouchers on its leg-2 channel |
| `engine.ts`, `do-backends.ts` | `CuspPaymentEngine`, the one interface the gateway calls (`hold`, `capture`, `release`, `creditProvider`). It runs on the Durable Objects in the Worker and on memory in tests |
| `admission.ts` | Reads a channel from chain and refuses anything that is not CUSP's shape (see below) |
| `session-mode.ts`, `request-auth.ts` | Session mode: `x-cusp-auth`, `x-cusp-channel`, `x-cusp-voucher`, receipt before voucher |
| `front-door.ts`, `mpp.ts`, `x402.ts`, `wire.ts` | The 402 front door: MPP `session`, x402 `exact`, x402 `batch-settlement` |
| `leg2.ts` | Opens, tops up and watches provider channels; `providerClaimIxs` is what a node sends to claim or withdraw |
| `settler.ts` | Claims leg-1 vouchers 4 channels per transaction, distributes to the vault, answers `request_close` with `settle_and_seal` |
| `ops-core.ts`, `ops.ts` | The settlement loop and the `PaymentsOps` Durable Object that runs it on an alarm |
| `node-vouchers.ts` | `GET /v1/node/vouchers`: a provider's latest voucher, for a request signed by one of its receipt keys |

## Paying CUSP

| Mode | Who signs vouchers | How much CUSP can take |
|---|---|---|
| `credits` | nobody: starter test credits are spent first | the grant |
| `operator` | CUSP's operator key, for exactly what was served | the deposit, capped at 5 test USDC |
| `session` | the buyer's key, after checking each receipt | what the buyer signed, plus a one-request credit when the operator enables receipt before voucher |
| MPP `session` | CUSP's operator key (`voucherSigner: "operator"`); each `use` carries the payer's bearer proof | the deposit, capped like operator mode |
| x402 `batch-settlement` | the client's key (client voucher mode); each request costs exactly the advertised amount | what the client signed |
| x402 `exact` | none: one TransferChecked of the price to the vault | the price |

**Holds.** Before routing, the engine reserves the request's worst case. After the receipt it captures the actual cost and releases the rest; a failed or empty completion captures nothing. x402 schemes bill a fixed price, so their holds are fixed-price.

**The settler claims only what was billed.** A buyer's voucher can run ahead of billing: a batch-settlement client prepays the request in flight, and a session buyer may sign headroom. The session keeps the highest voucher at or below what was actually billed, and that is the only one the settler claims. Unbilled headroom stays the buyer's.

**The front door.** A request with no account and no payment gets `402 Payment Required`. The 402 carries `WWW-Authenticate: Payment … intent="session"` and a `PAYMENT-REQUIRED` header with `batch-settlement` and `exact` offers. The client builds its own transaction (an `open`, or the exact transfer). CUSP decodes it and checks it statically: one canonical instruction, the fee payer used only as fee payer, rent payer and payee, CUSP's terms, a valid payer signature. Only then does CUSP co-sign as fee payer, confirm, run admission on the confirmed account, and serve. The reference `pay` CLI pays all three schemes; see the proofs below.

## Admission

The program lets a channel's payer choose the payee, splits, grace, voucher signer and mint freely, so a channel's existence proves nothing. A buyer could route the payee's share back to itself with splits, or open with a 1 s grace and withdraw before CUSP settles. CUSP meters nothing on a channel until its account passes `admitChannel`. The checks:

- the account is owned by the program and is the PDA of its seeds;
- the channel is open and the payee is the lifecycle key;
- the splits hash to exactly `[{ vault, 10000 }]`;
- the grace is at least 3600 s;
- the mint is the configured one;
- the voucher signer is the expected key;
- the deposit is within the minimum and the operator-mode cap.

Each refusal has a reason code.

## Settlement loop

`PaymentsOps` (one object, `idFromName("ops")`) runs a pass on its alarm, by default every 60 s:

- **Leg 2.** For each provider on its work list, the loop watches the channel. If the provider sealed it, the loop sends `distribute`, so the unspent deposit returns to the treasury, and marks the channel closed. It then opens a channel, or tops one up, within the deposit cap. `ProviderLedger.credit` adds a provider to the list when a credit finds no channel or low headroom. A provider stays on the list while its channel is live.
- **Leg 1.** The settler claims a channel once its unsettled value passes `PAYMENTS_SETTLE_AT_MICRO` (default 1 USDC) or its oldest voucher is `PAYMENTS_MAX_UNSETTLED_SECS` old (default 900). It sends 4 settles per transaction, then `distribute`. It answers a buyer's `request_close` with `settle_and_seal` carrying the final voucher. `AccountLedger.attachChannel` registers every channel with the loop.

A pass holds no money: the ledgers are the books, the chain holds the money, and a failed pass simply runs again. Without keys or an RPC URL a pass is a dry run.

**Worker configuration.**
- Secrets (hex 32-byte seeds): `LIFECYCLE_KEY` (leg-1 payee, fee payer, x402 sponsor), `OPERATOR_KEY`, `ROUTER_KEY`, `TREASURY_KEY`.
- Vars: `SOLANA_RPC_URL`, `LEG2_MINT`, `PAYMENTS_VAULT`, `PAYMENTS_CLUSTER`, `LEG2_MAX_DEPOSIT_MICRO` (router-key exposure cap, default 20 USDC), `PAYMENTS_OPS_INTERVAL_SECS`, `PAYMENTS_SETTLE_AT_MICRO`, `PAYMENTS_MAX_UNSETTLED_SECS`, `PC_TREASURY_OWNER` (the treasury owner the program was built with; the devnet and mainnet values are defaults).
- Durable Object bindings: `LEDGER`, `PROVIDER_LEDGER`, `PAYMENTS_OPS`.

## Proofs

`scripts/sf-payments.sh` runs a throwaway local validator with **the exact binary live on mainnet**. The script reads the binary once with a read-only `solana program dump` and checks its SHA-256 against the pin in the SDK (`e85f751c…`). An upgrade fails the pin until someone reviews it. Nothing is sent to mainnet.

| Step | What it shows | Last result |
|---|---|---|
| `leg1` | 8 operator channels admitted (a 1 s grace refused); 50 captures; threshold and 15-minute claims at 4 per transaction; replay and overspend refused; 7 cooperative closes and 1 answered `request_close`; vault = billed, refunds exact | 16/16 |
| `leg2` | a provider channel opened for waiting credits; a withheld voucher; the provider's own claim; top-up; the deposit cap; a forged router voucher above the deposit refused by the program (error 235); provider close, close-watch and rollover | 14/14 |
| `hub` | both legs through the settlement loop, from a paid request to the provider's withdraw | 11/11 |
| `front-door` (needs `CUSP_PAY_BIN`) | the test Worker in `wrangler dev` with the real Durable Objects, paid by `pay curl` over MPP session, x402 exact and x402 batch-settlement; the loop claims both channel types in one transaction and opens the provider's channel; the provider claims its signed voucher | 10/10, `docs/measurements/payments-front-door-localnet.json` |

On devnet, `api/test/payments/hub-run.ts --cluster devnet` ran the hub end to end with real channels and a CUSP test mint: 11/11 checks, explorer links in `docs/measurements/payments-devnet.md`.

## What mainnet channels look like

A read-only `getProgramAccounts` on 2026-12-12 (context slot 480,335,813) returned 219 channels. Four of them are the SDK test fixture (`sdk/test/fixtures/mainnet-payment-channels.json`).

| | Channels |
|---|---|
| Grace 900 s | 162 |
| Grace 3,600 s | 37 |
| Grace 86,400 s | 19 |
| Grace 172,800 s | 1 |
| Non-empty splits | 211 |
| USDC | 176 |

Most channels in the wild use splits and a 15-minute grace. CUSP's own channels use one 10000 bps split to the vault and a 3600 s grace. Clients that follow the 402 build exactly that shape; a channel opened out of band with other terms is refused.

## Not done yet

- x402 batch-settlement top-ups (a client whose deposit runs out opens a new channel) and server voucher mode.
- MPP client voucher mode and `topUp`.
- Fee payment through Kora. Today the lifecycle and treasury keys pay their own fees.
- Mounting the front door and `PaymentsOps` in the production Worker (`api/src/index.ts`, `wrangler.jsonc`).
