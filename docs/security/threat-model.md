# Threat model

What CUSP protects, from whom, how, and where the protection ends. It covers the devnet deployment as of December 2026.
Findings and their fixes are in [the December 2026 review](review-2026-12.md); how to report a problem is in
[`SECURITY.md`](../../SECURITY.md).

CUSP runs on Solana devnet with test USDC and has had no external audit.

## What is worth protecting

| Asset | Where it is | What losing it means |
|---|---|---|
| Buyers' credits and channel deposits | the gateway's ledger (Durable Objects), payment channels on chain | someone else spends them |
| Providers' earnings and stake | leg-2 channels, the program's stake vaults | work goes unpaid, or stake is taken |
| Prompts and answers | in transit; in the gateway's database for 7 days, for the verifier | private text is read |
| API keys and sessions | buyers' machines; the gateway stores only a hash of a key | someone spends as the buyer, up to the caps |
| Gateway secrets (`GATEWAY_KEY`, `SESSION_SECRET`, `OPERATOR_KEY`, `ROUTER_KEY`, `ADMIN_TOKEN`) | Cloudflare Worker secrets | forged countersignatures, sessions or vouchers; drained hub channels |
| Receipt key and provider wallet | the provider's machine | forged receipts in the provider's name; the wallet also controls its stake |
| Release signing key | offline, with the owner | code runs on every provider's machine |
| Program upgrade authority and admin | the owner's devnet key | the program can be replaced |
| Scores, tiers and receipts | the verifier, the gateway, anchors on chain | buyers are misled about who serves what |

## Who is trusted with what

```
buyer ──TLS──> gateway (Cloudflare Worker) <──TLS, dialled out── provider node ──> inference engine
                 │  │
                 │  └──> verifier (signed requests) ──> reference engine
                 └──> Solana: CUSP program, Foundation payment channels
```

- **Buyer to gateway.** Everything from a buyer is untrusted: the body, headers, keys, vouchers, sign-in messages.
- **Node to gateway.** Everything from a node is untrusted, also from a registered one: token counts, chunks, errors,
  load figures. A node proves only that it holds its receipt key.
- **Gateway to node.** The node accepts work only from the gateway it was set up with, over TLS. It still checks each
  request: the model, its capacity, and that the content is text.
- **Buyer to provider.** They never connect to each other. The signed receipt ties the provider to the exact request and
  answer.
- **Gateway to chain.** The program and the channels hold the money. The gateway can only move what a signed voucher
  allows.
- **App to wallet.** A passkey wallet's key is computed in the page from the passkey for each approval, then dropped; the
  browser keeps only the address and the passkey's id. Without passkey support the key is stored encrypted under a key
  scripts cannot read out. Code running in the app's own page could still ask either wallet to sign.
- **Gateway to Privy.** Email sign-in trusts Privy to check the emailed code and to hold those users' wallets. The gateway
  verifies Privy's token signature, app and expiry, and takes the wallet from Privy's API, never from the page.
- **CUSP itself.** Buyers and providers trust the hosted gateway to route honestly, to keep prompts to itself and to
  settle. Receipts, countersignatures and on-chain settlements let them check part of that afterwards.

## Attackers and what stops them

| Attacker | Wants | What stops it |
|---|---|---|
| Anyone on the internet | free inference, to exhaust the service | an account, a channel or an x402 payment before work starts; limits per IP (`/64` for IPv6), key, account and channel; bounded bodies; daily caps |
| Malicious buyer | to pay less than the cost, or get a deposit back after spending it | the worst case is held before dispatch; charge and record are one write; a channel cannot close under running requests; vouchers are cumulative and checked against the deposit |
| Malicious provider | to be paid for work not done, or to serve a cheaper model | never owed more than the buyer paid; receipts; the verifier's recounts, hidden test prompts and re-scoring; stake; suspension by an attestor |
| Someone replaying old data | to reuse a sign-in, a voucher or a verifier request | single-use challenges that expire after 10 minutes and name the page they are for; cumulative vouchers; nonces with a clock window |
| Malicious web page | to act as a signed-in visitor, or use a tool on their machine | bearer tokens, never cookies; CORS for account routes limited to CUSP's own pages; local servers bind to 127.0.0.1; the agents' payment relay refuses browser requests |
| Script injected into the app | keys and sessions kept in the browser | a Content-Security-Policy with a nonce per page: inline and third-party scripts do not run |
| Network attacker | to read prompts, or swap a release | TLS everywhere, HSTS; the node refuses a plain-http gateway; releases carry an Ed25519 signature that the installer and updater require |
| Supply chain | code in CUSP's build or packages | lockfiles, `npm ci`, actions pinned to commits, read-only CI tokens, weekly audits, CodeQL, Dependabot |
| Stolen API key | to spend the buyer's credits | per-key and per-account daily caps; revocation; `POST /v1/auth/signout` ends every session of a wallet |
| Compromised attestor key | to suspend honest providers or list bad ones | it cannot take stake or money; from the next program deploy it cannot list a provider below the minimum stake either; the admin can replace it |

## What CUSP does not protect against

These are limits of the design, not bugs. Do not send anything through CUSP that they rule out.

1. **Providers read the prompts they serve.** So does the gateway, which keeps requests and answers for 7 days so the
   verifier can check them. There is no confidential computing.
2. **A receipt does not prove which model ran.** It proves what the provider claimed and signed. The higher tiers add
   statistical evidence over many requests, never proof for one. `docs/spec.md` section 6 says what each tier covers.
3. **One operator.** CUSP runs the only gateway, verifier and attestor. It could route unfairly, withhold service or
   publish wrong scores. Receipts and settlements make some of that visible, not impossible.
4. **Who pays is public.** `/v1/generation` and the activity pages show the paying account, and channel payments are on
   chain.
5. **Credit in session mode.** A buyer paying from a channel can owe up to the smaller of its deposit and 0.25 USDC
   before the next voucher, and can walk away owing it.
6. **Paid but not served.** An x402 `exact` payment is final. If no provider answers, the amount stays as a credit for
   that payer instead of going back on chain. If the confirmation times out but the payment lands, the buyer has to ask.
7. **Over-reporting is corrected, not punished.** When a recount finds too many tokens billed, the buyer is credited
   and the endpoint flagged. Holding the amount back from the provider is bookkeeping, not yet a slash.
8. **Keys in the browser.** Email accounts and the local wallet keep their key in the browser's storage, in the clear.
   They are for devnet. Use a wallet extension for anything else.
9. **Traffic floods.** Rate limits protect the budget and the providers. Cloudflare has to absorb volume.

## Keys, if one leaks

| Key | Do this |
|---|---|
| API key | revoke it in the app; it stops everywhere within 30 seconds |
| Session | `POST /v1/auth/signout` with it |
| Receipt key | register a new one with the provider wallet and remove the old one on chain |
| Provider wallet | request unstaking and withdraw to a new wallet; the thief can do the same, so be quick |
| `SESSION_SECRET` | replace it: every session and open challenge ends |
| `OPERATOR_KEY`, `ROUTER_KEY` | replace the secret, set the new operator in the program, close the old channels |
| `GATEWAY_KEY` | replace it and publish the new public key; old receipts still verify under the old key |
| Release key | publish a new public key in `install.sh` and `update.ts`, and tell providers to reinstall: installed nodes trust the old key |
