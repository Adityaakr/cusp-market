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
| `front-door.ts`, `mpp.ts`, `x402.ts`, `x402-metered.ts`, `wire.ts` | The 402 front door: MPP `session`, x402 `exact`, `upto` and `batch-settlement` (client and server vouchers, top-ups, refunds) |
| `leg2.ts` | Opens, tops up and watches provider channels; `providerClaimIxs` is what a node sends to claim or withdraw |
| `settler.ts` | Claims leg-1 vouchers 4 channels per transaction, distributes to the vault, answers `request_close` with `settle_and_seal`, closes one-request channels left open, and reclaims the rent of closed ones |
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
| x402 `batch-settlement`, `voucherSigner: "server"` | CUSP's operator key, for exactly what was served; each request carries the payer's signature over its id, its highest price and an expiry, usable once | the deposit, capped like operator mode |
| x402 `upto` | CUSP's operator key, once, on a channel that lives for one request | the quoted price; the cost is taken and the rest returned in one transaction before the answer is sent |
| x402 `exact` | none: one TransferChecked of the price to the vault | the price |

**Holds.** Before routing, the engine reserves the request's worst case. After the receipt it captures the actual cost and releases the rest; a failed or empty completion captures nothing. x402 `exact` and client-voucher `batch-settlement` bill a fixed price, so their holds are fixed-price; `upto` and server-voucher `batch-settlement` bill the actual cost.

**The settler claims only what was billed.** A buyer's voucher can run ahead of billing: a batch-settlement client prepays the request in flight, and a session buyer may sign headroom. The session keeps the highest voucher at or below what was actually billed, and that is the only one the settler claims. Unbilled headroom stays the buyer's.

**The front door.** A request with no account and no payment gets `402 Payment Required`. The 402 carries `WWW-Authenticate: Payment … intent="session"` and a `PAYMENT-REQUIRED` header with the x402 offers for each mint. The client builds its own transaction (an `open`, or the exact transfer). CUSP decodes it and checks it statically: one canonical instruction, the fee payer used only as fee payer, rent payer and payee, CUSP's terms, a valid payer signature. Only then does CUSP co-sign as fee payer, confirm, run admission on the confirmed account, and serve. The reference `pay` CLI and the x402 TypeScript client pay it; see the proofs below.

## x402: what was compared and what CUSP offers

Sources, read in December 2026: Solana's x402 pages (solana.com/x402 and its docs), pay.sh with its docs, CLI and SDK source, and the x402 specification and its Solana schemes (x402-foundation/x402). All the channel schemes below run on the same payment-channels program.

| Option | The buyer pays | On chain | Fits |
|---|---|---|---|
| x402 `exact` | the quoted ceiling | 1 transfer per request | the simplest one-off call; overpays when the answer is short |
| x402 `upto` (Solana's second main scheme, and what pay.sh's own inference seller offers for per-token prices) | the actual cost | open and close per request; the rent is locked until it is reclaimed | the best one-off call for metered inference |
| x402 `batch-settlement`, client vouchers | the quoted ceiling | open once, claims 4 per transaction | flat prices, or a buyer who lets no one else sign |
| x402 `batch-settlement`, server vouchers | the actual cost | open once, claims 4 per transaction | **the best x402 fit for agents that make many calls** |
| MPP `session` (Solana's recommendation for metered inference, and pay's first choice) | the actual cost | the same | MPP clients |
| Session mode (CUSP's own headers) | the actual cost, after checking the receipt | the same | the strongest buyer control; needs CUSP's SDK |

**The decision.** Everything that worked stays. `upto` and server-voucher `batch-settlement` are added, with top-ups and refunds, because per-token prices need a charge that follows the answer. An agent opens one channel, authorizes each request with a signature and no transaction, is charged the cost, and takes the rest back. CUSP stays its own facilitator, in process, as pay.sh is: verifying and settling next to the ledger that bills leaves no third party between a payment and its request.

**Trade-offs.**
- Server vouchers mean CUSP signs the totals, so a buyer risks the deposit, never the wallet. pay and the x402 client therefore enter this mode only for operators the user has listed, and otherwise take the client-voucher offer. CUSP's SDK caps the escrow at the deposit unless told otherwise, can pin the operator key (`operators`), checks every charge against the receipt and stops at the first mismatch.
- `upto` costs CUSP two transaction fees per request. `X402_OFFERS` turns it off if that outweighs its use.
- `upto` and server-voucher offers are left out when a request's ceiling is above the operator-mode deposit cap.

**Audit of the earlier x402 flow**, against x402 version 2. Fixed: `batch-settlement` could not top up or refund; an error carried a code that is not in the spec; a stale cumulative amount was refused without the channel state a client needs to recover; an `exact` payment whose request then failed was kept with nothing served, and now pays for the same wallet's next request; a voucher signed for a cheaper request could go unclaimed after a dearer one failed. Unchanged: one canonical transaction shape, CUSP's key used only as fee payer, rent payer and payee, each transaction and each authorization accepted once.

**Refusals.** A refused payment gets a fresh 402 with the reason in `error` and no `PAYMENT-RESPONSE`: the x402 client ignores new terms when both are present. A wrong running total returns `invalid_batch_settlement_svm_cumulative_amount_mismatch` with `extra.channelState` and `extra.voucherState`, from which a client recovers.

**Refund.** `GET /v1/chat/completions` returns terms, and with a refund payload in `PAYMENT-SIGNATURE` closes the channel: the last total is settled, the rest goes back to the payer. A channel that nobody closes stays open for the payer to use or close.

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
- **Leg 1.** The settler claims a channel once its unsettled value passes `PAYMENTS_SETTLE_AT_MICRO` (default 1 USDC) or its oldest voucher is `PAYMENTS_MAX_UNSETTLED_SECS` old (default 900). It sends 4 settles per transaction, then `distribute`. It answers a buyer's `request_close` with `settle_and_seal` carrying the final voucher. `AccountLedger.attachChannel` registers every channel with the loop. A one-request (`upto`) channel is registered before its open is broadcast, so if the request dies on the way the loop closes it after two idle minutes and the deposit goes back. Once the program allows it (1500 slots after the open), the loop reclaims a closed channel's rent, 15 channels per transaction, when CUSP paid that rent.

A pass holds no money: the ledgers are the books, the chain holds the money, and a failed pass simply runs again. Without keys or an RPC URL a pass is a dry run.

**Worker configuration.**
- Secrets (hex 32-byte seeds): `LIFECYCLE_KEY` (leg-1 payee, fee payer, x402 sponsor), `OPERATOR_KEY`, `ROUTER_KEY`, `TREASURY_KEY`.
- Vars: `X402_OFFERS` (which x402 offers a 402 makes, in order, from `batch-settlement`, `exact`, `upto`, `batch-settlement:server`; unset, all four), `SOLANA_RPC_URL`, `LEG2_MINT`, `PAYMENTS_VAULT`, `PAYMENTS_CLUSTER`, `LEG2_MAX_DEPOSIT_MICRO` (router-key exposure cap, default 20 USDC), `PAYMENTS_OPS_INTERVAL_SECS`, `PAYMENTS_SETTLE_AT_MICRO`, `PAYMENTS_MAX_UNSETTLED_SECS`, `PC_TREASURY_OWNER` (the treasury owner the program was built with; the devnet and mainnet values are defaults).
- Durable Object bindings: `LEDGER`, `PROVIDER_LEDGER`, `PAYMENTS_OPS`.

## Proofs

`scripts/sf-payments.sh` runs a throwaway local validator with **the exact binary live on mainnet**. The script reads the binary once with a read-only `solana program dump` and checks its SHA-256 against the pin in the SDK (`e85f751c…`). An upgrade fails the pin until someone reviews it. Nothing is sent to mainnet.

| Step | What it shows | Last result |
|---|---|---|
| `leg1` | 8 operator channels admitted (a 1 s grace refused); 50 captures; threshold and 15-minute claims at 4 per transaction; replay and overspend refused; 7 cooperative closes and 1 answered `request_close`; vault = billed, refunds exact | 16/16 |
| `leg2` | a provider channel opened for waiting credits; a withheld voucher; the provider's own claim; top-up; the deposit cap; a forged router voucher above the deposit refused by the program (error 235); provider close, close-watch and rollover | 14/14 |
| `hub` | both legs through the settlement loop, from a paid request to the provider's withdraw | 11/11 |
| `front-door` (needs `CUSP_PAY_BIN`) | the test Worker in `wrangler dev` with the real Durable Objects, paid by `pay curl` over MPP session, x402 exact, batch-settlement and upto; by the SDK's `X402Session` (6 requests, a deposit, a top-up, the refund) and `X402Client` with `upto`; and by the x402 TypeScript client 2.35.0 over upto and batch-settlement with client and with server vouchers, each closed by its own refund; every payer is out exactly what it was charged; the loop claims both channel types in one transaction and opens the provider's channel; the provider claims its signed voucher; the loop reclaims the rent of the 6 closed channels | 18/18 (with `CUSP_X402_CLIENTS` and `CUSP_RECLAIM=1`), `docs/measurements/payments-front-door-localnet.json` |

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

- Streaming answers through the 402 front door.
- Parallel requests from one `X402Session`: the server takes them, the SDK sends one at a time.
- MPP client voucher mode and `topUp`.
- Fee payment through Kora. Today the lifecycle and treasury keys pay their own fees.
