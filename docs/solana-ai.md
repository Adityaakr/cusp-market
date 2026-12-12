# Solana AI and CUSP

[solana.ai](https://solana.ai) is the Solana Foundation's hub for AI on Solana ("Open Infrastructure for Intelligence"). It gathers the pieces an agent economy needs: ways for agents to pay (payment channels, x402, MPP, pay.sh), to be found and trusted (the Agent Registry, Confidential Compute), and to act (Solana Agent Kit, the Solana MCP, agent skills, the Developer Platform API). It also lists the GPU networks that settle on Solana.

CUSP is the forward market for LLM inference on Solana. It sits between those pieces and the GPU supply: providers sell inference forward as SPL claims, and agents and apps buy them, at a fixed price or per call. This page says, component by component, what CUSP uses today, what it plans to use and where each piece lives in this repository. Each workstream adds its own section below the overview, with what was built, the versions it was checked against and the evidence.

Read 2026-12-13. The sources are solana.ai and the repositories named below, at the commits pinned in [Versions](#versions).

## Overview

| solana.ai component | What it is | How CUSP uses it | Status in CUSP |
|---|---|---|---|
| **Payment channels** ([solana-foundation/payment-channels](https://github.com/solana-foundation/payment-channels), program `CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX`) | The Foundation's audited channel program: authorize once, pay as you go with signed vouchers, settle once | The spot lane's settlement. The gateway admits a channel only if the payee, splits, grace period, mint and voucher signer are safe for CUSP, then settles the best voucher | Client, admission check, settler and a localnet harness on the mainnet binary: [spot-payment-channels.md](spot-payment-channels.md) |
| **x402 and MPP** ([x402](https://github.com/x402-foundation/x402) `upto` for SVM; [mpp-specs](https://github.com/solana-foundation/mpp-specs), [paymentauth.org](https://paymentauth.org) `session`) | HTTP 402 payment standards. `upto` and `session` are the metered flavours, and both settle on the payment-channels program | The pay-per-call front door, so any agent can pay per request with no account. The gateway answers 402 with an `upto` or `session` challenge | Built: `gateway/src/spot/front-door.ts`, behind `CUSP_SPOT_FRONT_DOOR=1`, offering MPP `session` and x402 `upto` ([below](#402-front-door-and-the-k1-admission-switch-plan-items-1-and-2)) |
| **pay.sh** ([solana-foundation/pay](https://github.com/solana-foundation/pay), [pay-skills](https://github.com/solana-foundation/pay-skills)) | A CLI and MCP server that pay 402 challenges with a local wallet (`pay curl`, `pay claude`, `pay codex`), plus the open pay-skills catalog of paid APIs | Distribution: a pay-skills listing for CUSP inference. `pay curl` and `pay mcp` pay CUSP per call | Listing ready, not submitted. `pay curl` works against the native front door ([below](#402-front-door-and-the-k1-admission-switch-plan-items-1-and-2)) and through `pay gate` ([below](#agent-distribution-paysh-agent-kit-mcp-skills)) |
| **Agent Registry** ([8004 on Solana](https://github.com/QuantuLabs/8004-solana)) | On-chain identity, reputation and validation records for agents | Provider identity and a reputation feed of CUSP Score inputs and slashing, so agents can pick providers outside CUSP too | Being built on devnet on its own branch |
| **Confidential Compute** ([solana.ai/confidential-compute](https://solana.ai/confidential-compute)) | Code runs sealed in attested hardware (AMD SEV-SNP on Google Cloud, AWS Nitro Enclaves, Google Confidential Space). A Solana program checks the attestation once and writes a public record, which anyone can check for at most 1,500 compute units. In beta on devnet, mainnet after its audit | CUSP's top verified tier: providers whose serving stack runs in an attested enclave, so prompts are private and "which weights served this" is proven by hardware rather than spot checks | Research write-up on its own branch |
| **Solana Agent Kit** ([sendaifun/solana-agent-kit](https://github.com/sendaifun/solana-agent-kit)) | A toolkit that gives any agent framework Solana actions through plugins | A CUSP plugin: quote, buy inference, call, close | Built and tested ([below](#agent-distribution-paysh-agent-kit-mcp-skills)) |
| **Solana MCP** ([mcp.solana.com](https://mcp.solana.com), [solana-foundation/solana-mcp](https://github.com/solana-foundation/solana-mcp)) | The official Solana developer docs MCP, which ingests sources listed in `ingestion/sources.yaml` | Two parts. CUSP ships its own MCP server for buying inference, and an entry for the Solana MCP's source list so developer agents can find CUSP's docs | MCP server built and tested. Source entry prepared, not submitted |
| **Agent skills and llms.txt** ([solana-dev-skill](https://github.com/solana-foundation/solana-dev-skill), [pay-skills](https://github.com/solana-foundation/pay-skills)) | Skills and llms.txt files that make a service legible to agents | `public/llms.txt` on the site, and a CUSP skill (`distribution/skills/cusp/SKILL.md`) | Written |
| **Developer Platform API** (solana.ai, "the APIs that pay.sh and our other products run on") | Hosted APIs to provision wallets, move funds, set spending policies, screen addresses, pay out and issue tokens "without running Solana infrastructure" | Possible replacement or complement for CUSP's planned embedded wallets, fee sponsorship and signer keys | Assessed [below](#developer-platform-api-against-cusps-planned-wallet-and-signer-stack); no integration |
| **GPU networks**: Nosana, io.net, Akash, Render, Nous Psyche | Nosana: a GPU marketplace for AI inference, settled on Solana. io.net: a decentralized GPU network for training and inference, paid on Solana. Akash: an open cloud marketplace for renting GPUs. Render: distributed GPU rendering and compute. Nous Psyche: a network for training open models together, coordinated on Solana | Supply. Their operators can be CUSP providers: they bond, list blocks of a registered model and serve through a provider node. CUSP adds what spot GPU rental lacks: forward prices, delivery bonds and per-response receipts. Psyche-trained open models can be registered with their weights hashes | Not integrated. Provider onboarding is the same for any GPU source: `gateway/src/provider-node.ts` in front of any OpenAI-compatible server |

### How the pieces fit

```
          agents and apps
  Agent Kit plugin · CUSP MCP · pay.sh · skill / llms.txt     discovery and buying
                      │
       forward claims │ per-call 402 (x402 upto / MPP session)
                      ▼
   CUSP program (auctions, claims, channels, bonds)  ·  Foundation payment channels (spot)
                      │
               CUSP gateway ── receipts checked against the chain; Agent Registry reputation
                      │
   providers (any GPU: Nosana, io.net, Akash, Render, own racks; Confidential Compute for the top tier)
```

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

## Developer Platform API against CUSP's planned wallet and signer stack

This assessment uses only what solana.ai publishes about the Developer Platform. The site describes it as "the APIs that pay.sh and our other products run on. Provision wallets, move funds, and issue tokens through one API, without running Solana infrastructure", with three areas: payments and wallets, issuance, and trading. The only API surface shown is an illustration on the homepage: `POST /v1/wallets`, `POST /v1/payments`, `GET /v1/payments/{id}`, `POST /v1/policies` (for example a daily limit of 1,000 USDC), `POST /v1/compliance/screen`, `POST /v1/payouts` (to a bank account), and token issuance, allow-list and mint calls. On 2026-12-13 no public API reference, custody model, pricing or access terms were published, and sign-up was a form.

CUSP's plan for accounts and money movement has four pieces:

- **Embedded wallets (Privy)**, for email, social and passkey sign-in;
- **Fee sponsorship (Kora)**, so buyers never hold SOL;
- **A KMS payee key**, under a policy that signs only the payment-channels program's `settle`, `settleAndSeal` and `distribute` for CUSP's own channels;
- **A per-account managed voucher signer**, for API-key users who cannot hold a session key, capped at a small balance.

| Need | CUSP plan | Developer Platform, as published | Assessment |
|---|---|---|---|
| Wallet for a new user | Embedded wallet created at sign-in | `POST /v1/wallets` | Possible substitute. The custody model (MPC, TEE or custodial) is not stated, and that decides whether CUSP becomes a custodian. Keep the embedded-wallet plan until it is |
| Spending limits for agents | Session keys bound to one channel (spend is capped by the deposit); per-purchase caps in the MCP server and Agent Kit plugin | `POST /v1/policies` (daily limit shown) | Complementary. A policy on the wallet that funds channels adds a daily cap that CUSP does not have. Worth adopting for API-key and agent accounts once rule types are documented |
| Compliance screening | Not planned | `POST /v1/compliance/screen` | A gap CUSP has. Screening the payer before admitting a spot channel or a resale purchase belongs in the gateway. The screening provider and its coverage are not published, so this needs the docs first |
| Provider payouts in fiat | Providers withdraw USDC | `POST /v1/payouts` (bank payout shown) | Useful for GPU operators who want fiat. It is an add-on for providers, not part of settlement |
| Fee sponsorship | Kora | Not mentioned | Keep Kora. pay.sh's own gate sponsors fees for its clients, which covers that path |
| Payee key and settlement signing | KMS key with a program-scoped signing policy | Not mentioned (`/v1/payments` moves funds; nothing about signing arbitrary program instructions) | Keep KMS. CUSP's payee key must sign payment-channels instructions under a narrow policy, which a payments API does not offer |
| Managed voucher signer | Per-account signer in an HSM, KMS or Privy TEE, capped | Not mentioned | Keep the plan. Vouchers are Ed25519 messages for a specific program, not payments |

**Verdict:** no switch now. Adopt spending policies and compliance screening once their docs are public: they fill gaps in CUSP's plan rather than replacing a piece of it. Revisit wallets when the custody model is published. Kora, the KMS payee key and managed voucher signers stay, because they sign program-specific instructions that a payments API does not cover.

## Agent distribution: pay.sh, Agent Kit, MCP, skills

Every surface below uses one flow, `CuspBuyer` in `agents/src/buyer.ts`:

1. **Quote**: the cheapest live resale listing that covers the tokens wanted.
2. **Buy**: `buy_resale`, with the quote's price as the on-chain limit.
3. **Open a channel**: `open_channel` with a fresh session key. The wallet signs only transactions; the session key signs only vouchers.
4. **Call**: through `CuspGatewaySession`, which verifies each provider receipt against the chain before it signs the voucher.
5. **Close**: `request_close_channel`, then `close_channel` after the dispute period.

| Piece | Where | What it does |
|---|---|---|
| Solana Agent Kit plugin | `agents/src/agent-kit/plugin.ts` | `createCuspPlugin({ gatewayUrl, maxTokensPerBuy?, maxPricePerM? })` adds the actions `CUSP_QUOTE_INFERENCE`, `CUSP_BUY_INFERENCE`, `CUSP_CALL_INFERENCE` and `CUSP_CLOSE_CHANNEL`, plus typed methods (`agent.methods.cuspBuyInference(agent, …)`). It works with Agent Kit's Vercel AI, LangChain and OpenAI adapters |
| CUSP MCP server | `agents/src/mcp/server.ts` | Stdio. `cusp_models` and `cusp_quote` are read-only. With `CUSP_WALLET` set it adds `cusp_buy_inference`, `cusp_chat` and `cusp_close`, plus the resource `cusp://llms.txt`. Caps come from `CUSP_MAX_TOKENS_PER_BUY` and `CUSP_MAX_PRICE_PER_M` |
| pay.sh through `pay gate` | `distribution/pay/cusp-gate.yml`, `agents/src/pay/house-buyer.ts` | `pay gate api` answers 402 with x402 `upto`, priced at $0.50 per 1M tokens from the response `usage`. Behind it, a house buyer pays the CUSP gateway from forward claims it bought and passes the CUSP receipt through. It was built before the native 402 front door. Per-call buyers can now pay the gateway directly; the gate remains a way for an operator to resell claims it holds at its own per-token price |
| pay-skills listing | `distribution/pay-skills/providers/cusp/inference/` | `PAY.md` and an OpenAPI sidecar with `x-pay-metering` (`x402-upto`, `mpp-session`, per token). Passes `pay catalog check --no-probe` (pay 0.30.0) |
| Agent skill | `distribution/skills/cusp/SKILL.md` | When to use CUSP, which surface to use, the workflow, and the spend rules |
| llms.txt | `public/llms.txt` (served at `/llms.txt`) | CUSP and the agent buying flow, for any agent or crawler |
| Solana MCP source entry | `distribution/solana-mcp/sources-entry.yaml` | An entry for `ingestion/sources.yaml` in solana-mcp, so mcp.solana.com indexes CUSP's docs |

### Using it

```bash
# Everything, end to end, on local validators (starts the local stack itself)
scripts/agents-e2e.sh

# The CUSP MCP server for Claude Code against a running local stack
claude mcp add cusp --env CUSP_RPC=http://127.0.0.1:18899 --env CUSP_GATEWAY=http://127.0.0.1:18080 \
  --env CUSP_WALLET=/path/to/agent-keypair.json -- npx tsx agents/src/mcp/server.ts

# pay.sh: put the gate in front of a house buyer, then pay per call
CUSP_HOUSE_URL=http://127.0.0.1:18300 pay --sandbox gate api distribution/pay/cusp-gate.yml --no-register
pay curl -X POST http://127.0.0.1:1402/v1/chat/completions -H 'content-type: application/json' \
  -d '{"model":"cusp-stub/llama-3.1-8b-instruct","messages":[{"role":"user","content":"hi"}],"max_tokens":64}'
pay claude    # Claude Code with pay's MCP injected; its curl tool pays the same 402
```

`pay curl` and `pay claude` work unchanged against the gate. The local run has two quirks. First, pay's `--sandbox` mode expects Surfpool. Surfpool 1.0.0 could not decode the transactions pay 0.30 sends ("failed to deserialize … VersionedTransaction"), so the demo settles on a plain local validator running the mainnet payment-channels binary instead. Second, x402 has no localnet network id, so the client reads the challenge as devnet. `PAY_RPC_URL` points every client transaction at the local validator, and the demo's throwaway pay home holds a devnet entry for the test key. Neither quirk applies on mainnet.

### Evidence

`scripts/agents-e2e.sh` on 2026-12-13, Apple M5, Agave 4.1.2 test validator, pay 0.30.0. The full record is in [measurements/agents-e2e.json](measurements/agents-e2e.json).

- **Unit tests** (`cd agents && npm test`): 13 of 13. They cover quote selection and rounding, the plugin on a real `SolanaAgentKit` through `executeAction` and the Vercel AI adapter, input validation and caps, and the MCP tool set with and without a wallet over an in-memory transport.
- **Localnet** (`agents/test/localnet.test.ts`, local CUSP stack): 4 of 4.
  - **Agent Kit**: quoted 3,000 tokens at $0.33 per 1M (990 micro-USDC from Atlas Compute) and paid exactly the quote. The first call metered 76 tokens with all eight receipt checks passing. The follow-up on the same channel brought the total to 149. The close request was accepted (the stack's 600 s dispute period still running).
  - **MCP server over stdio**: offered all five tools and refused a purchase over the cap. It bought 2,500 tokens (825 micro-USDC), made a verified call (59 tokens), a second call (116 in total), and requested the close. `cusp://llms.txt` was served.
  - **House buyer**: the OpenAI `usage` matched the receipt's token count, and the receipt verified on the client side.
- **pay.sh**: 9 of 9 checks.
  - An unpaid request got a 402 with an x402 v2 `upto` offer in USDC, with a ceiling of 50,000 micro-USDC and a 900 s withdraw delay.
  - `pay curl` paid on the payment-channels program running the mainnet binary and got a 200 with a CUSP receipt that verifies.
  - The client paid 30 micro-USDC for 60 tokens: exactly the metered $0.50 per 1M, not the ceiling. The gate's operator received the same 30.
  - `pay mcp`, the server `pay claude` injects, paid through its `curl` tool and returned the completion with its receipt.

### Not done, and why

- **The pay-skills listing is not submitted.** The catalog requires a production HTTPS domain and a Solana mainnet 402. `service_url` is the placeholder `https://gateway.cusp.invalid` until CUSP runs a public gateway.
- **The Solana MCP source entry is not submitted.** Proposing it to solana-foundation/solana-mcp is an external step for the team.
- **The Agent Kit plugin is not published** to npm or proposed upstream. It lives in `agents/` and depends on `@cusp/sdk` by path.
- **The Agent Kit plugin and the MCP server buy forward claims only.** Adding per-call buying through the native front door (MPP `session` with CUSP's own session client) is the next step for both.

### Versions

| Source | Pinned |
|---|---|
| solana-foundation/pay | `dba98b8`; pay CLI 0.30.0 (npm `@solana/pay` 1.2.0) |
| solana-foundation/pay-skills | `2f0def0` |
| solana-foundation/payment-channels | `ab36e9b`; mainnet binary sha256 `e85f751c…` (pinned in the SDK) |
| solana-foundation/mpp-specs | `a938bfd` |
| x402-foundation/x402 | `5a74911` |
| sendaifun/solana-agent-kit | `1254fe5`; npm `solana-agent-kit` 2.0.10 |
| solana-foundation/solana-mcp | `44b808f` |
| QuantuLabs/8004-solana | `6b344c9` |
| @modelcontextprotocol/sdk | 1.32.2 |
