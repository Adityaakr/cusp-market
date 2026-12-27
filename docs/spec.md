# CUSP v2 specification: an open marketplace for AI inference

Status: **devnet build in progress.** Nothing in this repository runs on mainnet. Mainnet waits for an external audit
and the owner's decision.

This file is the contract between the packages. Each package owns its own internals. Anything that crosses a
package boundary is defined here, and a change to it goes into this file first, in the same commit as the code.

## 1. What CUSP is

CUSP is one OpenAI-compatible endpoint in front of inference providers that anyone can run. It gives a developer
four things:

- **choose** a provider for a model by price, speed or reputation;
- **verify** which model served each request, using a signed receipt with published checks;
- **pay** per request in USDC over Solana payment channels;
- **see** each provider's measured reputation.

A share of every request funds the developers of the open model that served it.

**Wording rules.** These are enforced by `lib/cusp/copy.test.mts`.

- Never write that Solana verifies model execution. Named verifiers check models off chain. Solana holds identity,
  stake, prices, evidence roots and scores, and moves the money.
- "Verified" never appears without a tier (section 6), and every tier label links to what it does not prove.
- Nothing claims mainnet or real money until the owner says so.

## 2. Packages and ownership

| Path | Package | Owns | Runs on |
|---|---|---|---|
| `protocol/` | Anchor workspace, program `cusp` v2 | Identity, stake, offers, evidence anchors, scores, developer vaults (section 8) | Solana devnet |
| `sdk/` | `@cusp/sdk` | Receipt v1, Foundation payment-channel client, request auth, program client, API types | Browser, Node, Workers |
| `api/` | `cusp-api` (new) | The gateway. OpenAI API, routing, node connections, receipts, payments, accounts, directory | Cloudflare Workers + Durable Objects + D1 |
| `node/` | `@cusp/node` (new) | The provider node and the `cusp-node` CLI. Engine adapters, receipt signing, outbound connection, earnings | Provider machines (macOS, Linux, Docker) |
| `verifier/` | `cusp-verifier` (new) | Admission, canaries, token recounts, sampled re-execution, score, anchoring, developer-claim checks | A small always-on machine, plus a rented GPU |
| `gateway/` | `@cusp/gateway` (library) | Reused building blocks: `spot/` (channel admission, settler, 402 front door, MPP session), `metering/`, `registry/` (HF manifests, `cusp.json` claims), `bench/`, `agent-registry/` (8004) | Imported by `api/`, `node/`, `verifier/` |
| `app/`, `components/`, `lib/` | Next.js site and app | Marketing site, developer console, provider console, model developer console, network and status pages | Cloudflare Workers (OpenNext) |
| `agents/`, `distribution/` | `@cusp/agents` | MCP server, Agent Kit plugin, pay.sh listing | Wherever the agent runs |

## 3. Constants (devnet)

| Name | Value |
|---|---|
| Cluster | `devnet`, genesis `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG` |
| Public RPC | `https://api.devnet.solana.com` (100 requests per 10 s per IP; servers use their own RPC URL from env) |
| Settlement and stake mint | `2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum`: CUSP test USDC, classic SPL Token, 6 decimals, mint authority the CUSP owner key, no freeze authority. One mint for program v2 config (`init_config`), the api's leg 1 and leg 2 (`LEG2_MINT`) and the node's settlement; every component takes it as configuration, never as a constant. Circle's devnet USDC (`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`, 6 decimals) is accepted too: buyers pay and top up in it (`PAYMENT_MINTS`, 1:1 USD, the ledger stays in USD), providers may be paid in it (`/v1/account/payout`) and may stake in it (`allow_stake_mint`). |
| Payment channels program (Solana Foundation) | `CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX` |
| Agent registry (8004) | `8oo4J9tBB3Hna1jRQ3rWvJjojqM5DYTDJo5cejUuJy3C` (optional mirror) |
| Solana Attestation Service | `22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG` (v1.1) |
| CUSP program v2 | `84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE` (config `8i3Jmzrzj74S2LgVCUqUouaPbRgKqxxCQ2M8ynBNPF6R`; deploy proof in `docs/measurements/program-v2-devnet.md`) |

**Units**
- Money is in **micro-USDC** (`bigint`, 6 decimals).
- Prices are micro-USDC **per 1M tokens** (`TOKENS_PER_PRICE_UNIT`).
- Fees are in basis points:
  - CUSP fee: `fee_bps` = 200.
  - Model developer share: `dev_share_bps` = 100.
  - Optional developer royalty: `royalty_bps` 0 to 1000, set by a claimed developer.

**Model ids** are `author/slug`, lowercase, as on OpenRouter: `qwen/qwen3-8b`, `google/gemma-4-26b-a4b-it`,
`openai/gpt-oss-20b`. Every model id maps to one **manifest root**, the Merkle root over every pinned file in the
Hugging Face repo at a commit (`gateway/src/registry/manifest.ts`). A quantised build is a different manifest with a
`base` pointer.

## 4. Receipt v1

Defined in `sdk/src/receipt-v1.ts`. The node signs one receipt per request with a receipt key registered on chain,
and the gateway countersigns it.

```ts
interface ReceiptV1 {
  v: 1;
  requestId: string;         // gateway-assigned, ULID
  provider: string;          // provider authority pubkey (base58)
  signer: string;            // receipt key pubkey; must be registered for `provider`
  model: string;             // CUSP model id
  manifestRoot: string;      // hex; the manifest the node says it loaded
  quantization: string;      // one of QUANTIZATIONS
  kvCacheDtype: string | null;
  engine: string;            // "vllm" | "sglang" | "llama.cpp" | "ollama" | "mlx" | "lmstudio" | "workers-ai" | "upstream"
  engineVersion: string | null;
  gpuClass: string | null;   // e.g. "apple-m5-24gb", "rtx-3090-24gb", "h100-80gb"
  servedVia: "self" | "upstream";
  upstream: string | null;   // upstream provider name when servedVia = "upstream"
  sampling: { temperature: number | null; top_p: number | null; top_k: number | null; max_tokens: number | null; seed: number | null };
  requestHash: string;       // hex, see below
  responseHash: string;      // hex, see below
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  finishReason: string | null;
  ttftMs: number;
  latencyMs: number;
  queueMs?: number;          // optional parts of ttftMs, when the engine reports them
  prefillMs?: number;
  timing?: { receivedAt: number; firstTokenAt: number | null; lastTokenAt: number | null }; // optional, see below
  servedAt: number;          // unix ms
  offerVersion: number;      // the on-chain Offer.version priced
  nonce: string;             // 16 random bytes, hex
}
interface SignedReceiptV1 { receipt: ReceiptV1; signature: string /* hex ed25519 over receiptV1Message */ }
interface Countersignature { requestId: string; receiptHash: string; billedMicro: string; payer: string; channel: string | null; cumulativeMicro: string | null; signer: string; signature: string }
interface TimingStatement { requestId: string; receiptHash: string; requestHash: string; provider: string; acceptedAt: number; dispatchedAt: number; firstTokenAt: number | null; lastTokenAt: number | null; doneAt: number; signer: string; signature: string }
```

**Encoding rules**
- `receiptV1Message(r)` is the UTF-8 encoding of `"cusp.receipt.v1\n" + canonicalJson(r)`. `canonicalJson` sorts
  keys at every level, writes no whitespace, and drops undefined values (`sdk/src/receipt.ts`).
- `receiptHash` is `sha256(receiptV1Message(r))` in hex.
- The countersignature message is `"cusp.countersign.v1\n" + canonicalJson(countersignature without signature)`.
- The timing statement message is `"cusp.timing.v1\n" + canonicalJson(statement without signature)`, signed with the
  gateway's countersigning key.

**Signed timing.** `timing` is the node's own clock (unix ms): when it received the request and sent its first and
last token. It is inside the signed receipt, so it is tied to the request hash, the model build and the receipt key,
and it is anchored with the receipt. It must hold together: `receivedAt <= firstTokenAt <= lastTokenAt`,
`firstTokenAt - receivedAt = ttftMs` and `lastTokenAt - receivedAt <= latencyMs` (1 ms of rounding allowed); both
token times are null when no token was sent. A receipt whose timing does not hold together fails the gateway's check.
Older nodes leave it out; an absent field is not in the signed message, so those receipts hash as
before. The gateway signs its own clock for the same request in a `TimingStatement` (`cusp.timing.v1`): accepted,
sent to the node, first and last token relayed, done, naming the receipt hash and the request hash. A buyer holds the
two against each other: the node's time to first token and to last token must fit inside the gateway's, measured
from sending the request (`sdk/src/receipt-verify.ts`, 50 ms allowed for clock granularity).

**`requestHash`** is the hex sha256 of `canonicalJson` over the following fields, after the gateway has applied its
defaults:
- `model`, `messages`;
- `tools ?? null`, `tool_choice ?? null`, `response_format ?? null`;
- `max_tokens ?? null`, `temperature ?? null`, `top_p ?? null`, `top_k ?? null`, `seed ?? null`, `stop ?? null`.

The gateway sets `seed` on every request where the buyer did not. It forwards exactly the hashed body to the node.

**`responseHash`** is the hex sha256 of `canonicalJson({ content, reasoning, tool_calls, finish_reason })`, built
from the fully assembled assistant message. Missing fields are `null`. `tool_calls` is the assembled array as in a
non-streaming response.

**Where the buyer sees it**
- Non-streaming: the response body carries a top-level `cusp` object.
- Streaming: the final usage chunk (the one with `usage`, before `data: [DONE]`) carries the same `cusp` object.

The `cusp` object is
`{ requestId, provider, model, manifestRoot, tier, costMicro, receipt: SignedReceiptV1, countersignature, timingStatement }`.
OpenAI SDKs pass unknown fields through. `GET /v1/generation?id=<requestId>` returns the same object, plus
`timing_statement`, `anchor` (the Merkle proof once the hourly root is posted) and `audit` (once checked).

**Checking an answer.** `verify(receipt, response, opts)` (`@cusp/sdk/receipt-verify`) checks any of these shapes
offline: the provider's signature, the request and answer hashes, the signed timing and both clocks, the
countersignature, the timing statement and the anchor proof; given what was read from Solana it also checks the
receipt key's registration and the anchored root. Each check passes, fails, or is skipped for want of input, with a
sentence saying why. The same checks run in `cusp-receipt verify <request id | file>` (reads Solana devnet itself),
in `GET /v1/receipts/verify?id=` and `POST /v1/receipts/verify` (public; section 10), and on the `/verification` page.

## 5. Node to gateway protocol (outbound WebSocket)

A node **dials out** to the gateway, so no tunnel, domain or open port is needed. The gateway holds one connection
per node in a `ProviderConnection` Durable Object.

- Connect: `wss://<api>/v1/node/connect`, subprotocol `cusp-node.v1`.
- Frames are JSON text messages, each with a `t` field.
- The node sends `hello` within 5 s or the gateway closes the socket.

| Direction | `t` | Fields |
|---|---|---|
| node → gw | `hello` | `v: 1`, `provider`, `signer`, `ts` (unix s), `nonce` (hex 16 B), `sig` (hex ed25519 over `"cusp.node.hello.v1\n" + provider + "\n" + signer + "\n" + ts + "\n" + nonce`), `node` (below) |
| gw → node | `welcome` | `sessionId`, `status` (`registered` \| `probation` \| `active` \| `suspended` \| `unregistered`), `heartbeatMs`, `gateway` (the pubkey that signs this provider's leg-2 vouchers: the router key, or the gateway key when they are one), `countersigner` (optional: the pubkey that countersigns receipts) |
| gw → node | `req` | `id` (requestId), `body` (OpenAI chat request, `stream: true`, `stream_options.include_usage: true`, model = CUSP model id), `deadlineMs`, `offerVersion` |
| node → gw | `chunks` | `id`, `data`: array of raw OpenAI chunk JSON strings, batched up to 50 ms or 16 chunks |
| node → gw | `done` | `id`, `receipt` (SignedReceiptV1) |
| node → gw | `error` | `id`, `status` (HTTP-like), `code`, `message`, `retryable` |
| gw → node | `cancel` | `id` |
| gw → node | `voucher` | leg-2 voucher: `channel`, `cumulative` (string micro-USDC), `expiresAt`, `signer`, `signature` (section 7) |
| node → gw | `status` | `inflight`, `capacity`, and when they change `models` and `load` (below) |
| gw → node | `provider` | `status`: the provider's registration changed on chain while this node stayed connected |
| gw → node | `cosign` | `id`, `message` (base64): the legacy transaction message that registers this node's receipt key (below) |
| node → gw | `cosigned` | `id`, `signature` (hex, null when refused), `error` |
| gw → node | `warm` | `model`, `until` (unix ms): keep this model in memory until then. A node may ignore it |
| both | `ping` / `pong` | `ts` |

The `node` object in `hello` is
`{ version, engine, engineVersion, gpuClass, capacity, models: NodeModel[], endpoint?: string, load?: NodeLoad, features?: string[] }`. Each `NodeModel` is
`{ id, manifestRoot, quantization, kvCacheDtype, contextLength, maxOutput, supports: { tools, json, reasoning, logprobs }, community? }`; `community` describes a model outside the
catalogue that this provider publishes (section 10, "Community models").

**Gateway checks on `hello`**
- The signature is valid and `|now − ts| ≤ 60 s`.
- The nonce has not been seen in the last 10 minutes.
- `signer` is a registered receipt key of `provider` (`ReceiptKey` PDA, section 8).
- Prices come from the provider's on-chain `Offer` accounts. Anything the node sends about price is ignored.
- An unregistered provider may connect but gets `status: "unregistered"` and is routed only canaries, so its
  operator can see admission results before staking.

**Registering from the browser.** `add_receipt_key` needs the wallet's signature and the receipt key's, and a node that
only watches its wallet holds just the second. The dashboard builds the transaction (`sdk/src/provider-tx.ts`, the same
builder `cusp-node register` uses), the gateway relays its message to the node as `cosign`, and the wallet signs last
and sends. A node that can do this lists `cosign` in `features`. The node trusts neither the browser nor the gateway:
it signs only a legacy message whose fee payer is its own provider, whose two signers are that wallet and its receipt
key (read-only), and which holds nothing but `register_provider`, exactly one `add_receipt_key`, `register_model` and
`upsert_offer` for that provider, plus compute budget (`node/src/cosign.ts`).

**Registration changes.** The gateway re-reads a provider when its page or `cusp-node register`, `offer`, `stake` or
`settle` asks (`POST /v1/providers/{authority}/sync`), and all of them on its schedule. While a node is connected it also
looks up the newest transaction on its provider's account, every 20 s in an unregistered node's first 15 minutes and
every 60 s after that, so a change signed elsewhere is found too. A connected node whose status, key or offers changed is updated at once, without
reconnecting, and gets a `provider` frame when its status changed.

Rules:
- One request in flight per `id`.
- The node maps the CUSP model id to its local engine model name using its own config.
- The node must return the engine's own usage numbers, not its own counts.
- `cancel` aborts the engine request.
- A missing heartbeat for 2 × `heartbeatMs` drops the connection, and in-flight requests fail over. The node is listed as
  offline from then on, also when its connection never closed (a sleeping machine, a lost network).
- A receipt key that connects for another provider (`cusp-node login`) moves to it; the earlier provider no longer lists it.

**Warm capacity.** Loading a large model takes minutes, so a node reports its engine's state and the gateway plans
ahead of the traffic.

- `load` is `{ phase, since, coldStartMs, pending }`. `phase` is `loading` (the engine does not answer yet), `ready` or
  `draining`. `coldStartMs` is how long the last start took, from boot to the engine answering. `pending` lists the
  models a loading node will serve. They are not in `models`, so a gateway that ignores `load` does not route to them.
  A node that sends no `load` counts as `ready`.
- The gateway **never routes to a node that is `loading` or `draining`**. A `models` list replaces the previous one, so
  a model left out of it stops being routed. If the only providers of a model are loading it, the 503 carries
  `Retry-After` and `error.retry_after_s`, estimated from measured cold starts.
- Every 5 minutes the gateway plans warm nodes per model from two loads and takes the larger: requests in flight over
  the last 10 minutes, counting those it turned away, and the load in the coming 45 minutes one day and one week
  earlier. A model with a request in the last day keeps at least 1 warm node, and one with 200 keeps 2. A raised target
  holds for 15 minutes. `GET /v1/capacity` publishes the plan; operators' autoscalers may follow it. It is advice for
  the whole network: it reserves nothing and promises no traffic.
- The gateway sends `warm` to that many Ollama nodes, because Ollama unloads idle models. Other engines keep theirs.
- A loaded model still answers slowly after a pause, so the same nodes (at least one ready node per model) get a
  keep-warm request of 8 output tokens once they have been idle for 9 minutes. The node answers and signs it like any
  other and CUSP pays for it. It is logged as `traffic = 'warm'` under the account `cusp:warm` and counts for nothing
  else: no public figure, endpoint median, capacity plan, probation, referral or developer share.

A node may also publish an `endpoint` (HTTPS) for direct mode. The gateway then calls
`POST <endpoint>/v1/chat/completions` with `x-cusp-auth` (`sdk/src/request-auth.ts`), and the node verifies that the
signer is the gateway key. Direct mode is optional. The WebSocket is the default.

## 6. Verification tiers

Shown per endpoint and per request. The verifier decides the tier and writes it to the directory. Anchoring follows
section 8.

| Tier | Applies to | Proves | Does not prove |
|---|---|---|---|
| `signed` | every request | The provider claimed model M with manifest R for this exact request and response, and cannot deny it | That M ran |
| `metered` | open-weight models with a pinned tokenizer | Billing matches the visible tokens, counted with M's tokenizer (asynchronous recount; differences are credited back) | That the tokens came from M; hidden reasoning |
| `audited` | every listed endpoint | Canary prompts the provider cannot tell apart from real traffic match M's reference band over the last 7 days | Any single request; 8-bit quantization; a provider that spots canaries |
| `re-executed` | self-hosted vLLM endpoints with a calibrated band | A secret ~2% sample of real requests, re-scored with Token-DiFR on a reference, matches M's weights under the request's seed | Unsampled requests; fp8 against bf16; 8-bit KV cache; speculative decoding |
| `upstream-attested` | resellers of TEE upstreams (NEAR AI, Phala) | The upstream's attested enclave signed this request and response | Model weights unless the upstream's measurement pins them |

**Failures**
- Deterministic faults are not billed and suspend the endpoint. These are: a bad signature, a wrong signer, a hash
  that does not match the relayed bytes, a receipt model or manifest that does not match the listing, and usage
  greater than relayed.
- Statistical failures raise the audit rate and lower the score.
- Nothing is slashed automatically in v1.

**How the verifier decides** (`verifier/`):
- `metered`: the manifest has a pinned tokenizer, recounts ran in the last 7 days, and the usage flag is down. The flag
  goes up when, over at least 10 recounts, more than 25% of responses were billed beyond the recount and the excess
  is over 0.5% of tokens. Every response billed beyond `meter()`'s allowance gets a credit note, flag or not.
  Responses with tool calls are not recountable and count against coverage.
- `audited`: `metered` holds, and at least 20 canaries in 7 days pass a one-sided binomial test: the endpoint fails
  when `P(X ≤ passes | n, 0.8) < 1e-6`, and is suspect (audit rate ×10) below 0.01. A canary is temperature 0 and
  passes when the receipt verifies against what was sent and received, the manifest is listed, and the output shares
  at least half of the reference's tokens before the first divergence (E2's rule, on pinned-tokenizer token ids).
- Admission runs the same canaries (12, with `alpha` 1e-3) plus health, offer, streaming and non-streaming receipts,
  token parity, tool calls (schema accuracy and trigger agreement with the reference, after Moonshot's K2 Vendor
  Verifier), JSON mode, and the declared capacity in flight.

**Admission on a schedule** (`verifier/src/loop.ts`, run by the `cusp-verifier` Worker, `verifier/worker/`):
- Every 5 minutes the verifier looks at the endpoints connected to the gateway. It runs admission once per provider,
  node key and manifest, for manifests it holds reference answers for. Other manifests wait until theirs are made.
- The references are greedy answers generated once from the pinned weights, with thinking on and off. A canary is
  judged against the nearer of the two. They are kept private, because a node could replay them.
- A failed admission is reported and tried again after 1 hour, doubling up to 24 hours, or as soon as the node has
  been offline and returns. A run the verifier could not buy (HTTP 401, 402, 403, 429) or finish is not reported.
- When every connected model of a Registered provider has passed, the verifier, an attestor of the program, signs
  `set_provider_status` to Probation. `reason_hash` is the sha256 of the passing report's JSON.
- It signs the move to Active when section 9's probation rule is met and no endpoint is flagged. It never suspends.
- An admitted endpoint then gets about 6 canaries a day at random times, ten times as many while it is suspect.
- Each step also recounts up to 100 requests from the feed, for manifests it holds references for. An answer billed
  beyond the recount gets a credit note, and the usage flag follows the `metered` rule above.
- At least hourly it reports every endpoint that admission has judged: tier, flags, coverage and score. It never
  reports right after an audit canary, because a report at that moment would tell the provider which request was a test.

**Routing by the results** (`api/src/verifier/standing.ts`). The gateway reads the latest endpoint report per provider
and manifest, and the latest admission report per node, from `verifier_reports`. A node's hello never clears them.
- A failing flag (`canary_band`, `usage_inflation`, `difr_band`) takes the endpoint out of routing until a later
  report clears it.
- A suspect flag (`canary_suspect`, `difr_suspect`), or a failed latest admission of that node, cuts its routing
  weight to a quarter.
- The router's weight is the score times this standing (section 10).
- Requests from `VERIFIER_ACCOUNTS` are never held back, so canaries still reach a held endpoint and can see it recover.
- Endpoint views (`/v1/providers/:provider`, `/v1/models/:id/endpoints`, `/v1/node/status`) carry the reason in
  `reason`, and `routing`: `weight`, `held` (`failed_verification` or `probation_cap`), the verifier's tier, flags and
  latest admission, and the probation cap. A held endpoint shows `routable: false`.

**Re-execution** (`verifier/src/difr/`, `verifier/difr/`):
- The sample is secret but checkable. Day `e`'s secret is `HMAC-SHA256(master, "cusp.difr.sample.v1" ‖ e u64 LE)`.
  A request is in the sample when the first 53 bits of `HMAC-SHA256(secret, requestId)`, read as a fraction, are
  below 2% (20% while the endpoint is `difr_suspect`). The verifier posts
  `sha256("cusp.difr.commit.v1" ‖ secret)` before day `e` starts and the secret after it ends (report kind `sample`).
- A sampled request is rendered with the pinned chat template. The provider's output is re-tokenized and
  teacher-forced through a vLLM reference holding M's weights. Each token's margin is
  `max_v(logit_v + T·G_v) − (logit_gold + T·G_gold)`, with the Gumbel noise `G` re-drawn from the request's seed the
  way vLLM's sampler draws it, after vLLM's top-k/top-p masking. At `T = 0` the margin is the logit gap to the argmax.
  Margins are clipped at 5. A token outside the reference's top 64 counts as 5.
- Engines whose sampler the reference does not reproduce (llama.cpp, MLX) are scored seedless: each token's margin is
  the logit gap to the reference's own argmax, at any temperature, against the calibration of that engine class. For
  a GGUF build the reference is the pinned file itself on llama.cpp, with full logits.
- Calibration is per deployment class: manifest, quantization tier class (16-bit, fp8, int8, 4-bit, from the
  receipt's `quantization`), engine, engine minor version and GPU class, as the receipt names them. An honest deployment of the class answers at least 200 seeded requests. The first half fits the per-token mean
  `mu` and the per-request dispersion `tau² = Σ(S_i − mu·N_i)² / ΣN_i`. The second half is cut into 20-request
  windows, and none of them may fail.
- An endpoint's sampled requests over 7 days give `z = (ΣS − mu·ΣN) / sqrt(max(tau², 0.001)·ΣN)`. It fails above
  4.75 (`difr_band`, a statistical incident) and is suspect above 2.33. A decision needs at least 20 requests and
  1,000 tokens, unless `z > 9.5`. `re-executed` is `audited` plus a pass.
- Tool-call answers, and sampled answers without a seed on a seed-reproducing engine (vLLM), are not re-scored. The
  gateway sets a seed on every request.

**Developer claims and usage** (`verifier/src/claims/`):
- Before the claim verifier signs `attest_model_claim`, the model entry's own HF repo, at its current main, must hold
  a valid `cusp.json` (schema `cusp.claim/1`, royalty at most `max_royalty_bps`). The file's bytes must match the
  tree's blob id, and the same commit must still carry every weight shard of the registered manifest with the pinned
  SHA-256. `evidence_hash` is the sha256 of the evidence's canonical JSON (sorted keys): repo, commit, blob id,
  parsed claim and shard counts. A challenger re-runs the same reads.
- The daily usage root holds, per manifest, the developer share (`dev_share_bps` plus royalty) of independent-buyer
  spend. Each request's share is rounded up on its own, as the gateway billed it. A credited request counts at its
  recounted usage. The verifier's canary accounts, and any account named as a provider's or developer's own, accrue
  nothing. The gateway's cron computes it for each ended UTC day at the program's `dev_share_bps`
  (api/src/royalty/vaults.ts), publishes the leaf file at `/v1/anchors/usage/{day}.json`, anchors it, and
  `fund_dev_vaults` moves exactly its total; `cusp-verifier usage` and `fund-dev-vaults` produce the same file by
  hand. `GET /v1/dev/vaults` reads each vault's balance from chain, with the funding history.

**Verifier and api.** The verifier buys canaries like any buyer: ordinary API keys on ordinary accounts, with
`provider: { only: [provider], allow_fallbacks: false }`. The node sees only the forwarded body, so it cannot tell
them apart. Everything else is signed with the verifier key:

`x-cusp-verifier: v1 signer=<base58> ts=<unix s> nonce=<hex 16 B> sig=<hex ed25519>`, signed over
`"cusp.verifier.v1\n" + METHOD + "\n" + path_with_query + "\n" + ts + "\n" + nonce + "\n" + sha256hex(body)`. The api
accepts keys in `VERIFIER_KEYS`, at most 120 s of skew, and each nonce once.

| Route | Body | Notes |
|---|---|---|
| `GET /v1/verifier/feed?after=&limit=` | `{ records: FeedRecord[], next }` | Oldest first. A record has the request id, time, `buyer` (sha256 of the account), provider, signer, model, manifest, status (`ok`, `empty`, `error`, `timeout`, `rate_limited`, `receipt_fault`), `belowCapacity` for failures, billed micro-USDC, offer terms with fee bps, the hashed request fields, the assembled response, the receipt and the countersignature |
| `POST /v1/verifier/reports` | `{ items: Report[] }` → `{ accepted }` | Idempotent by item `id`. Kinds: `admission` (served by `GET /v1/node/admission`), `sample` (publish the commitment, and later the secret, on the status page), `usage` (the day's usage root and leaves, for `anchor_epoch` kind Usage and `fund_dev_vaults`), `score` (one leaf of the day's tree with its proof and gate: the leaderboard, and `GET /v1/scores/{epoch}/{hash}.json` for the 8004 mirror), `credit` (give `buyerMicro` back to the buyer and hold `providerMicro` back from the next leg-2 voucher), `endpoint` (tier, coverage, flags, score: write to `endpoints`), `incident`, `audit` (per request, served in `/v1/generation`'s `audit`) |

| `GET /v1/verifier/providers/:provider` | `{ provider, status, statusAt, organicRequests, distinctBuyers, blockhash }` | Status read from the chain now. Traffic leaves out the provider itself and the accounts in `VERIFIER_ACCOUNTS`; a buyer counts from 100,000 micro-USDC spent |
| `POST /v1/verifier/status` | `{ provider, tx }` → `{ signature, status }` | Relays a signed transaction holding exactly one `set_provider_status` for that provider, to Probation or Active, and nothing else |

`chain_status` in `GET /v1/providers`, `/v1/providers/:provider` and `/v1/providers/:provider/live` is the status on
chain. `status` there says `probation` for Registered and Probation alike, because both are routed the same way.

Every failed check in an admission report carries `fix`, the operator's next step. An endpoint report carries
`fixes` for each flag. The node (`cusp-node status`) and the provider dashboard show both as they are
(`verifier/src/operator.ts`). Types are `verifier/src/api/contract.ts`. A credit is `billed − buyerCost(recounted usage)` with the api's rounding
(`api/src/pricing.ts`).

## 7. Payments

The gateway (CUSP) is the hub. Both legs use the audited Solana Foundation payment channels program, unchanged.

**Leg 1: buyer to CUSP.** One Foundation channel per buyer in any mint of `PAYMENT_MINTS` (devnet: CUSP test USDC and Circle's devnet USDC):
- payer = buyer;
- payee = CUSP lifecycle key, 0% share;
- recipients `[{ cusp_settlement_vault, 10000 }]`;
- `authorized_signer` = the buyer's session key (client-signed) or the CUSP operator key (API-key mode);
- grace 3600 s;
- `expires_at` 0.

A 402 offers every accepted mint: one MPP `session` challenge (`www-authenticate`) and one x402 offer per scheme for
each, the primary mint (`LEG2_MINT`) first; the payment names the mint it pays in and is checked against that mint's
terms. Session-mode channels may use any accepted mint. The vault, the lifecycle payee and the channel program's
treasury hold a token account for each mint.

| Mode | Who signs vouchers | Cap |
|---|---|---|
| `credits` | nobody. Starter test credits granted by CUSP to each new account, spent first | Starter grant (default 2 USDC test value) |
| `operator` | CUSP operator key, after each request, up to the deposit. The buyer uses an API key | Channel deposit, at most 5 test USDC per key on devnet |
| `session` | the buyer's session key, cumulative, only after checking the receipt. Request auth is `x-cusp-auth`, `x-cusp-channel`, `x-cusp-voucher` | Whatever the buyer signed |
| `x402` / `mpp` | x402 `batch-settlement`: the client's own key (client voucher mode, fixed price per request). With `voucherSigner: "server"`: the CUSP operator key, for the actual cost, each request authorized by the payer's signature. x402 `exact`: none, one transfer to the vault. x402 `upto`: the CUSP operator key, once, on a channel that lives for one request. MPP `session`: the CUSP operator key, with the payer's bearer proof on each call | Per the scheme; MPP as `operator` |

**Holds.** Before routing, the payment engine reserves the worst case:
`(promptTokensEstimate × priceIn + max_tokens × priceOut) × (1 + fees)`. After the receipt it captures the actual
cost, where actual = receipt usage × offer price × (10000 + fee_bps + dev_share_bps + royalty_bps) / 10000, and
releases the rest. A failed or empty completion captures 0.

**Leg 2: CUSP to provider.** One CUSP-funded Foundation channel per provider:
- payer = CUSP treasury;
- payee = the provider authority, 100%;
- `authorized_signer` = CUSP router key;
- grace 86400 s;
- mint = the provider's payout mint when the channel opens: CUSP test USDC (the default, `LEG2_MINT`) or any other
  mint of `PAYMENT_MINTS` the provider chose with `POST /v1/account/payout`. A change applies from the next channel;
  top-ups stay in the open channel's mint.

After each response that passes the deterministic checks, the gateway signs the provider's next cumulative voucher
for its share (usage × offer price) and sends it as a `voucher` frame. Nodes settle whenever they like, because
`settle` and `distribute` are permissionless. `GET /v1/node/vouchers` returns the latest voucher for a provider;
the request must be signed by its receipt key. Its `mint` is the mint the provider's money is in (the open channel's,
else the payout mint) and `payoutMint` the mint its next channel opens in; `cusp-node withdraw` uses `mint`.

**Settlement.** A cron settles leg-1 vouchers when unsettled value passes a threshold, or every 15 minutes, 4
channels per transaction, then calls `distribute`. It answers any `request_close` with `settle_and_seal` within the
grace period. The loop is the `PaymentsOps` Durable Object on its alarm; it also opens, tops up and close-watches leg-2
channels. The settler only claims a voucher at or below what was billed, so prepaid headroom is never settled.

**Developer share.** A daily job moves `dev_share_bps` + royalties of settled usage from the CUSP vault into each
model's `DevVault` using `fund_dev_vaults`, with a usage Merkle root (section 8).

## 8. Program v2 (`protocol/programs/cusp`)

The program is off the per-request path. Accounts:

| Account | Seeds | Main fields |
|---|---|---|
| `Config` | `["config"]` | admin, pending_admin, operator, attestors[3], claim_verifier, pauser, usdc_mint, fee_bps, dev_share_bps, max_royalty_bps, min_stake, unbonding_secs, claim_window_secs, unclaimed_sweep_secs, paused |
| `ModelEntry` | `["model", manifest_root]` | slug, hf_repo, hf_commit, weights_root, manifest_root, licence_class, quantization, base_manifest, claim { state, payout, royalty_bps, claimed_at, challenge_until, evidence_hash }, registered_by |
| `DevVault` | `["devvault", manifest_root]`, plus a USDC token account owned by the PDA | accrued, withdrawn, monthly accrual ring |
| `Provider` | `["provider", authority]` | authority, name, manifest_uri, manifest_hash, status { Registered, Probation, Active, Suspended, Exiting }, stake, unbonding_amount, unbonding_at, agent_asset, leg2_channel |
| `ReceiptKey` | `["rkey", key]` | provider. One PDA per key, so a key can belong to only one provider |
| `Offer` | `["offer", provider, manifest_root]` | price_in, price_out, price_cached (micro-USDC per 1M), context_length, max_output, quantization, flags, version, active |
| `EpochAnchor` | `["anchor", kind u8, epoch u64]` | kind { Receipts = 0 (hourly), Usage = 1 (daily), Score = 2 (daily) }, root, uri, count, posted_at, challenge_until, poster |
| `ProviderModelStats` | `["stats", provider, manifest_root]` | score_bps, r_bps, v_bps, l_bps, t_bps, n_effective, epoch, last_fault_epoch |
| `OpenWeightsPool` | `["pool"]`, plus a USDC token account | unclaimed funds swept after 12 months |

Instructions:
- **Governance:** `init_config`, `update_config`, `set_role`, `propose_admin`, `accept_admin`, `set_paused`.
- **Models:** `register_model` (anyone), `attest_model_claim` (claim verifier), `challenge_model_claim` (anyone),
  `finalize_model_claim` (anyone, after the window), `withdraw_royalty` (claimed payout), `sweep_unclaimed` (anyone,
  after `unclaimed_sweep_secs`).
- **Providers:** `register_provider` (stake ≥ min_stake, transferred to a stake vault, in the settlement mint or in
  a mint the admin allowed: its `StakeMint` PDA `["stake_mint", mint]` is the one remaining account), `update_provider`,
  `add_receipt_key`, `remove_receipt_key`, `add_stake`, `request_unstake`, `withdraw_stake` (after unbonding),
  `set_provider_status` (attestor, with a reason hash).
- **Offers:** `upsert_offer` (bumps version), `close_offer`.
- **Evidence:** `anchor_epoch` (operator for Receipts and Usage, attestor for Score), `post_score` (anyone, with a
  Merkle proof against the Score root).
- **Developer money:** `fund_dev_vaults` (operator; total must equal the transfer).

Leaf encodings (sha256, domain-separated):
- score leaf `"cusp.score.v1" ‖ provider ‖ manifest_root ‖ epoch u64 LE ‖ score_bps u16 ‖ r u16 ‖ v u16 ‖ l u16 ‖ t u16 ‖ n u32`;
- receipt leaf `"cusp.rcpt.v1" ‖ receiptHash`;
- usage leaf `"cusp.usage.v1" ‖ manifest_root ‖ epoch u64 ‖ amount u64`.

Merkle nodes are `sha256(0x01 ‖ min(a,b) ‖ max(a,b))` and leaves are `sha256(0x00 ‖ leaf bytes)`.

Devnet parameters:
- `min_stake` 10 USDC;
- `unbonding_secs` 7 days;
- `claim_window_secs` 7 days;
- `unclaimed_sweep_secs` 30 days, so the sweep can be tested.

Mainnet will use 100 USDC, 14 days, 14 days and 12 months.

**Details fixed by the program** (`docs/protocol.md` has the full tables):
- A provider is its authority key in every seed and leaf (`provider`, `offer`, `stats`), as in receipt v1. The stake
  vault is `["stake", authority]`, the developer vault's USDC `["devvault_usdc", manifest_root]`, the pool's USDC
  `["pool_usdc"]`. `EpochAnchor` seeds use the kind byte (Receipts 0, Usage 1, Score 2) and the epoch as u64 LE.
- Every integer in a leaf is little-endian. Tree builders sort leaf hashes ascending, drop duplicates, pair
  neighbours left to right and carry an odd last node up unchanged (`verifier/src/merkle.ts`); a proof is the list
  of sibling hashes from the leaf up.
- Epochs: Receipts use the unix hour, Usage and Score the unix day. `anchor_epoch` takes an extra `leaves_hash`
  (sha256 of the published leaf file) and refuses an epoch that has not ended. Anchors are immutable.
- `post_score` only replaces an older epoch; a zero score records `last_fault_epoch`.
- `add_receipt_key` is signed by the provider and by the receipt key itself.
- Added instructions: `correct_model` (claim verifier: rewrites a squatted entry's descriptive fields, never its
  root, vault or claim), `resolve_model_claim` (admin: uphold or reject a challenged claim), `set_royalty` (claimed
  payout), `set_leg2_channel` (operator), `distribute_pool` (operator: pays claimed models from `OpenWeightsPool`
  against a usage root). `register_model` also opens the model's `DevVault`; `init_config` also opens the pool.
- `fund_dev_vaults` and `distribute_pool` fund each vault at most once per usage epoch. Their remaining accounts are
  `(DevVault, vault USDC)` per entry, with the `ModelEntry` first for `distribute_pool`.
- Pause stops everything that brings in money, identities or claims; unstaking, closing offers, removing keys,
  status changes, anchors and score posts keep working.
- Events are Anchor log events (`emit!`), not self-CPI.
- `set_usdc_mint` (admin) switches the settlement mint while no provider, model or pool money exists; the new pool
  vault is `["pool_usdc", mint]` and `OpenWeightsPool.vault` points at it. Devnet settles in CUSP's test USDC
  (`2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum`, minted by the CUSP owner key); Circle's USDC stays the default
  and the mainnet mint.
- `allow_stake_mint` / `disallow_stake_mint` (admin) add or remove a mint providers may stake in besides the
  settlement mint (6 decimals; on mainnet only USDC), as a `StakeMint` account. A provider's stake vault keeps the mint
  it was created with, and `add_stake`, `request_unstake` and `withdraw_stake` move only that mint, so disallowing a
  mint stops new registrations in it, never a staked provider's own money. Devnet allows Circle's devnet USDC
  (`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`); `cusp-node login --register --stake-mint circle` stakes in it.

## 9. Score

Computed by the verifier per (provider, model manifest) and UTC day, over a 14-day window with a 7-day half-life.
Test vectors live in `verifier/test/score-vectors.json` and are shared with the program's tests.

```
LB(s, n) = one-sided 95% Wilson lower bound on (s + 8, n + 10)
R = min(LB(organic_ok, organic_n), LB(canary_ok, canary_n))   organic counts capped at 10% per buyer
V = min(LB(canary_pass, canary_n), LB(usage_ok, all_n))
L = min(1, median_p90_ttft(model) / p90_ttft(provider))
T = min(1, goodput_per_usd(provider) / median_goodput_per_usd(model))
r = clamp((R - 0.80) / 0.19, 0, 1);  v = clamp((V - 0.90) / 0.09, 0, 1)
G = 0 after an upheld fault in 30 days; 0.5 on probation; 1 otherwise
score_bps = round(10000 * G * max(r,.01)^0.4 * max(v,.01)^0.4 * max(L,.01)^0.1 * max(T,.01)^0.1)
```

Probation ends after 7 days, 1,000 organic requests and 5 distinct buyers. On probation, routed spend is capped at
20 × stake per day. The gateway enforces the cap for providers whose status on chain is Registered or Probation. Before
a request is sent, its hold (the most it can be billed) is reserved in the provider's ledger object against what was
billed since 00:00 UTC and what running requests still hold; one that does not fit goes to another provider, or gets a
503 `probation_cap`. So the billed total never passes 20 × stake, however many requests run at once. Once it reaches
the cap, the provider is not routed again until the next UTC day. The verifier's own requests (`VERIFIER_ACCOUNTS`) are
neither held back nor counted. A provider on probation with no stake is not routed.

The verifier writes an endpoint's score to the directory only once the 14-day window holds at least 20 canaries and
20 organic requests (weighted, after the dust filter). Before that the formula's prior holds every provider near zero,
so the endpoint report carries the score as `coverage.score` with `posted: false`, and the directory keeps its
starting value.

**Inputs, exactly** (`verifier/src/score/`):
- A day of age `a` (0 = the scored day, up to 13) weighs `2^(−a/7)`, so counts are fractional.
- `canary_ok` counts canaries that got a response; `canary_pass` counts those that also passed every check (receipt,
  manifest, reference band, tool calls). `all_n` counts requests whose usage was recounted.
- Organic: buyers under 100,000 micro-USDC spent with the endpoint in the window are dropped, then each buyer is
  scaled down to at most 10% of the weighted organic attempts.
- `p90_ttft` is over canary samples and `p50_tps` over all samples in the window, unweighted, nearest rank. The model
  median is across every provider of the manifest with samples. With no samples, `L` or `T` is 1.
- Goodput (owner direction, 2026-12-24: reputation uses goodput, not raw throughput). A request is good when it
  answered, met the SLO (TTFT at most 3,000 ms and, where measured, decode speed at least 10 tokens/s) and passed
  quality: a canary passed every check, or an organic request was not over-billed on recount. `goodput_per_usd` is
  the weighted good requests over weighted USD spent, on canaries plus the capped, dust-filtered organic traffic.
  It is null when nothing was spent. The model median is across the manifest's providers with a value. `T` is 1
  when either side is null. `p50_tps` still feeds the SLO and the stats pages. The leaf layout is unchanged: `t`
  now holds the goodput ratio.
- The score leaf's `r`, `v`, `l`, `t` are `round(10000 × value)`. Its `n` is `round(all_n)`.

**Score tree.** Leaf hashes are sorted ascending and de-duplicated. Each level pairs neighbours left to right, and an
odd last node is carried up unchanged. Proofs are sibling lists that verify with the section 8 node rule. The program
checks the proof and stores the leaf's fields; it does not recompute `score_bps`, because `pow` is the one step where
f64 results may differ by an ulp between languages. The vectors carry every component, so either side can check it.

The design's worked-example table (report 3.6) was computed from rounded components, and it took `V = R` in some
rows. The vectors give the exact results for the same scenarios next to the table's values.

**Anchoring.** Each day the attestor anchors the root of the day that just ended (`anchor_epoch` kind Score) with
`leaves_hash` = sha256 of the published leaf file: canonical JSON (section 8) of
`{ schema: "cusp.scores/1", epoch, root, leaves: [{ leaf, bytes, hash, proof, gate }] }`, leaves sorted by hash. Then
it posts every leaf through `post_score`; anyone may repeat that from the file. An anchor already present with the
same root is reused; a different root is an error (`verifier/src/chain/anchor.ts`, `cusp-verifier anchor-scores`).

**8004 mirror.** After the day's root is anchored, CUSP's attestor writes each leaf to the provider's Solana Agent
Registry agent as feedback. tag1 is `cusp.score.v1` and tag2 is `e<epoch>`. The value is `score_bps` with 2 decimals,
and the score is the same rounded to 0-100, so ATOM counts it. `feedbackFileHash` is the leaf's tree hash
`sha256(0x00 ‖ leaf)`, and the URI is `cusp:score:<epoch>:<hash>` or the gateway's copy of the leaf and proof. A
reader checks the leaf against the anchored root and does not have to trust the attestor. The program's record is
the authority; the mirror is for 8004 readers (`gateway/src/agent-registry/score.ts`).

### Referral rewards

A referral (`api/src/referrals/rules.ts`) counts once the invited provider is past probation and has served 100 correct
requests to real buyers. What it pays (`rewards.ts`, numbers in `config.ts`, served at `GET /v1/referrals/program`):

| | |
|---|---|
| Referrer's share | 1% of the invited provider's earnings, for 180 days |
| Starts | when that provider is past probation and has served 1,000,000 counted tokens; nothing for work before that |
| Invited provider's rebate | 0.5% of its own earnings for the 30 days after probation: the same as a CUSP fee of 1.5% |
| Paid from | CUSP's 2% fee. Per request, share plus rebate never pass the fee CUSP was paid on it. The provider's pay is untouched |
| Cap | 1,000 USDC per referrer in any 30 days; the rest waits. Payouts under 0.01 USDC wait too |

**What counts.** Each request the verifier recounted and passed is written once to `referral_work`, with its reward or
the reason it was left out. Unchecked, failed and refunded requests earn nothing. A buyer has to be independent of both
providers and spend its own money (`origins.ts`). A request is left out when:
- the paying wallet, the API key's owner or the payment channel's payer is one of the two providers;
- the buyer signed up from a network either of them used;
- the buyer shares a funder with either: the wallet that sent its first SOL, or a recent sender of a payment mint. CUSP's
  own wallets, and funders with 1,000 or more transactions (exchanges, public faucets), link nobody;
- the spend is above what the buyer paid in: starter and faucet credits do not count;
- the buyer is one of the verifier's accounts.

While a buyer's funders cannot be read from chain, its requests wait. These checks are heuristics. Behind them, the
arithmetic holds: one person who is buyer, provider and referrer pays 3% on top and gets at most 1.5% back.

**Taking back.** Work refunded, or failing a later check, is voided and comes off the referrer's next payouts across all
of its invites. When the verifier flags the provider, or it is suspended, its rewards stop for good and the last 7 days
are voided. If the two providers turn out to share a network, a node or a funder, everything is voided.

**Payout.** Work is paid once one full UTC day has passed after the day it was served, so re-execution results are in. A
wallet gets one transfer a day, recorded with its lines (`referral_payouts`, `referral_payout_lines`). The signature is
stored before the transaction is sent, and a new one is made only when the old one can no longer land. The cron pays
when the gateway holds `OPERATOR_KEY`; otherwise `api/scripts/referral-payout.ts` does. Both refuse mainnet.

**Other perks.**
- The Recruiter badge, `GET /v1/referrals/leaderboard`, and first places in `GET /v1/referrals/queue`, the order in which
  CUSP looks at independent providers for admission. The queue admits nobody by itself.
- A `cusp.referral` record (value 1, no score) on the referrer's 8004 entry for each counted referral, written by
  `gateway/src/agent-registry/cli.ts mirror-referrals` once the referrer linked its entry.
- While an invited provider is on probation and short of its 100 requests, its weight in the router's draw is
  multiplied by 1.25. A held endpoint is still dropped, one with a cut weight gets no lead, and the probation cap applies.

## 10. Public HTTP API (`api/`)

**OpenAI-compatible**
- `POST /v1/chat/completions`. Streaming, tools, JSON mode, plus a `provider` object with OpenRouter's field names:
  `order`, `only`, `ignore`, `allow_fallbacks`, `sort` (`price` | `throughput` | `latency`), `max_price`
  { prompt, completion }, `quantizations`, `require_parameters`, `min_tier`.
- **Model fallback** (`api/src/routing/models.ts`). A request may name `models: [...]` besides `model`, tried in order;
  `cusp/auto` in either place is the best live model for the request (reputation × √size ÷ price, or `sort`). Then,
  unless the request says `fallbacks: false` or `provider.allow_fallbacks: false`, the other live models follow, closest
  first: same family, same size class, the rest. A model is a choice only while a live endpoint of it can take this
  request under the same `provider` rules. Up to 3 models are tried, up to 3 providers each, moving on when a provider
  refuses, errors or sends no first token in time (60 s, or four times its estimate for a long prompt; only while
  another could take over). An unknown id is a 404, never skipped. `route: "fallback"` is accepted.
  The response `model` and the receipt name the model that ran. `cusp.requested_model` and `cusp.fallback_reason` (null
  with no fallback, and for `cusp/auto`) and the headers `cusp-requested-model` and `cusp-fallback-reason` declare the
  switch; a buyer's client refuses one that is not declared (`answeringModel` in `sdk/src/response.ts`). Each model tried
  has its own hold at its own price, released before the next; a pay-per-request call stays within what was paid.
  With no `max_tokens`, the default is cut to an endpoint's max output and to the context left after the prompt.
- **Thinking** (`sdk/src/thinking.ts`). `reasoning: { effort: "none" | "minimal" }`, `reasoning: { enabled: false }`,
  `reasoning_effort: "none" | "minimal"` or `chat_template_kwargs: { enable_thinking: false }` turns thinking off for a
  model with a switch in the conversation (Qwen3: `/no_think`). The gateway appends `\n\n/no_think` to the last user
  message (a text part for array content; never twice) before it hashes and forwards the request, for each model it
  tries that has the switch; other models get the buyer's messages. The rule is fixed, so a buyer rebuilds the hashed
  messages (`hashedRequestFor`). `low`, `medium` and `high` leave thinking on; no engine-independent way caps how long a
  model thinks, so there is no thinking budget and no server default: a request that says nothing gets the model's own
  behaviour, with the model's default `max_tokens` (4,096 for Qwen3), which leaves room to answer. gpt-oss always thinks.
- `GET /v1/models`. OpenAI shape plus `cusp` { manifestRoot, author, licence, pricing range, endpoints count, tiers, speed }.
  `speed` is `{ ttft_p50_ms, tps_p50 }` of the live endpoint that finishes a 200-token answer first, null before one is measured.
  Community models follow the catalogue, with `cusp.community: true`.
- `POST /v1/messages` (Anthropic) later.

**Catalogue**
- `GET /v1/models/{author}/{slug}/endpoints`: one row per provider endpoint, with price, quantization, context,
  tier, score, uptime, ttft and tps.
- `GET /v1/providers`, `GET /v1/providers/{authority}`. The detail carries the on-chain stake as chain sync last read
  it: `stake_micro`, `stake_mint` (the stake vault's mint) and `stake_mint_name`, null for a provider not seen on chain.
- `GET /v1/providers/{authority}/onboarding`: what the dashboard's "Next steps" reads: the address's nodes (connected,
  version, whether they can `cosign`, each model with `accepted`, `routable` and `reason`), its registration as last read
  from chain, and what `fund` hands out (null when off).
- `POST /v1/providers/{authority}/sync`: read this provider and its payout channel from chain now
  and update its connected nodes. It answers what it read, with the active offer per model.
- `GET /v1/providers/{authority}/live`: what a dashboard polls every few seconds: the provider's nodes, its earnings and
  `rev`, which changes when anything on its pages would. It reads a few rows by index however busy the provider is, and
  answers for any address. `GET /v1/providers/{authority}/activity`: its nodes, the last 24 hours, failed requests and
  earnings per day; counts over many requests may be up to a minute old. Answers are `no-store` unless a route sets its
  own lifetime.
- `GET /v1/generation?id=`: receipt, countersignature, timing statement, anchor proof, audit. `audit` lists the
  verifier's checks of that request (`recount`, and `token-difr` once the day's sample secret is published), or null.
  Canary audits are never shown, so a provider cannot look its own requests up and learn which were tests.
- `GET /v1/receipts/verify?id=` and `POST /v1/receipts/verify` (`{ request_id }` or `{ receipt, response?, request? }`,
  at most 512 KB): the section 4 checks as `{ ok, request_id, receipt_hash, recorded, checks, evidence }`. The gateway
  adds the provider's receipt keys, the anchor proof and the root read from Solana, whether a pasted receipt is the
  one it recorded, and for an id the request and answer it keeps for 7 days (only pass or fail comes back).
- `GET /v1/provider-insights`: per catalogue model, for a provider choosing one: `measured`, the median output tokens
  per second by device class (the gpuClass a node reports) over nodes seen in the last 7 days; `paid_requests_7d`
  and `paid_completion_tokens_7d`, what buyers paid for in the last 7 days (CUSP's own and keep-warm traffic left out);
  `live_nodes`; and `price_out_micro`, the lowest and median provider output price. It names no provider and no node.
  `cusp-node models catalog` and the models page show a measured speed from it on devices like the operator's (else an
  estimate, labelled), and an earnings estimate only when the model had paid demand in those 7 days ("no paid demand
  yet" otherwise).
- `GET /v1/network/stats`, `GET /v1/status` (components, incidents, last anchor, settler lag). Both carry the speed
  figures: the median time to first token over the whole network (`ttft`) and on the provider and model serving now
  with the lowest one (`fastest_route`), each with its request count `n` and `window`: `24h` with at least 200 timed
  requests that day, else `7d`, else `all` when 7 days hold fewer than 5. A route needs 5 requests to be named. The time
  is the one in the provider's signed receipt, from receiving the request to its first token. `end_to_end` is the
  median over the same requests by the gateway's clock, from the request reaching it to the first token it relayed, so
  the gateway's own time is in it (the buyer's own network is not). `/v1/status` has them under `first_token`.
- Every answer carries a `Server-Timing` header: `gateway` is the time from the request reaching the gateway to its
  node having it, and the other entries are the steps of that time, which partly overlap (`key`, `directory`, `hold`,
  `relay`; `failed_node` for a node that was tried and did not answer).
- Speed is measured over the requests of people using CUSP. CUSP's own (release checks, the verifier, live tests, demo
  runs) are marked `internal`, by account (`POST /v1/admin/internal-accounts`) or by the request itself
  (`x-cusp-traffic: internal`), and left out. They were served, so they stay in the request and token counts.
  `GET /v1/admin/network/speed` shows the figures with and without them.
- `GET /v1/capacity`, `GET /v1/capacity/{author}/{slug}`: warm nodes wanted, ready and loading per model (section 5).

**Accounts**
- `POST /v1/auth/challenge` and `POST /v1/auth/verify`: sign-in with a Solana wallet, which returns a session token.
  Each challenge works once. `POST /v1/auth/privy` returns the same session for a Privy access token (email sign-in);
  the account is the user's Privy Solana wallet. `POST /v1/auth/signout` ends every session of the wallet; API keys keep working.
- `GET|POST /v1/keys`, `PATCH|DELETE /v1/keys/{prefix}`: API keys, shown once and stored hashed. `POST` and `PATCH` take
  a `name` and the key's rules ("Key rules" below). `GET` returns them with `spent_today_micro`, `spent_total_micro`,
  `daily_left_micro` and `total_left_micro` for active keys.
- `GET /v1/account`: credits, channel, spend and limits; with an API key also `key`: its name, prefix, rules and spend.
- `GET /v1/credits/deposit` (no auth): where to send a top-up:
  `{ address, cluster, mints: [{ mint, name, decimals, tokenAccount }], minMicro, maxMicro }`. `address` is the
  payments vault; `tokenAccount` its associated token account for that mint.
- `POST /v1/credits/deposit { signature }` (wallet session or API key): credits a confirmed top-up 1:1 in USD and
  returns `{ account, signature, mint, mintName, creditedMicro, balance, explorer, duplicate }`. The transaction must
  be signed and fee-paid by the account's wallet, move one accepted mint from the wallet's token account to the vault,
  be at most 24 hours old and at least `minMicro`; the credit is what both left the wallet and reached the vault.
  Idempotent per signature (the same account gets the same 200 with `duplicate: true`). Errors: 409
  `deposit_pending` (not confirmed yet, `retry_at`), 409 `deposit_used` (credited to another account), 400
  `deposit_wrong_sender`, `deposit_wrong_destination`, `deposit_wrong_mint`, `deposit_too_small`, `deposit_too_old`,
  `deposit_failed`; 503 `deposits_unavailable`.
- `GET /v1/account/deposits`: the account's top-ups, newest first:
  `{ data: [{ kind: "deposit", signature, mint, mint_name, amount_micro, slot, block_time, created_at, credited, explorer }] }`.
- `POST /v1/credits/faucet`: free test credits for a signed-in wallet (session token): `FAUCET_MICRO` (5 test USDC)
  once per wallet per 24 hours while it holds less than `FAUCET_BELOW_MICRO` (1), at most `FAUCET_PER_IP_PER_DAY` (10)
  wallets per network a day, within a network-wide backstop `FAUCET_DAILY_MICRO`. Returns
  `{ account, grantedMicro, balance, nextClaimAt }`; refusals are 429 `rate_limit_error` with a code
  (`faucet_wallet_limit` with `retry_at`, `faucet_has_credits`, `faucet_network_limit`, `faucet_daily_budget`).
- `GET /v1/account/usage`: per request, with receipts.
- `GET|POST /v1/account/payout`: a provider authority's leg-2 payout mint. `GET` returns
  `{ provider, isProvider, mint, default, mints: [{ mint, name }] }`; `POST { mint }` (wallet session only, not an API
  key) sets it for a registered provider (404 `not_a_provider` otherwise, 400 `invalid_mint` for a mint not accepted).
- `POST /v1/account/channel/open { depositMicro, signer?, mint? }`: the unsigned leg-1 `open` (section 7) for the wallet
  to sign and send: payer, rent payer and fee payer the wallet, payee the lifecycle key, splits `[{ vault, 10000 }]`, grace
  3600 s, `authorized_signer` the operator key (operator mode, deposit at most `OPERATOR_DEPOSIT_CAP_MICRO`, default 5
  USDC) or `signer` (session mode). Returns `{ transaction, signers, channel, mode, mint, depositMicro, signer, payee,
  gracePeriodSecs, lastValidBlockHeight }`. `POST /v1/account/channel/open { channel }`, once it is on chain, checks it
  against leg-1 admission and attaches it to the account (operator mode) or reports it admitted (session mode, used
  with `x-cusp-channel`); again after a top-up to refresh the deposit. 404 `channel_not_found`, 409 `not_your_channel`
  or `channel_refused`, 400 `deposit_over_cap`, `invalid_mint`.
- `POST /v1/account/channel/topup { amountMicro, channel? }`: the unsigned `top_up` of the account's channel.
- `POST /v1/account/channel/close { channel? }`: CUSP's settler runs `settle_and_seal` with the best voucher, then
  `distribute` (the rest of the deposit returns to the wallet), now. A channel the settler does not track gets the
  wallet's own unsigned `request_close` instead (`by: "wallet"`).

**Key rules.** Limits on one API key, for an agent that spends on its own (`api/src/keys/policy.ts`). Only a wallet
session sets them, so whoever holds the key cannot change them. In a `PATCH`, a field left out stays and null clears it;
an edit reaches every gateway isolate within 30 seconds.

| Field | Rule | Refused with |
|---|---|---|
| `daily_cap_micro` | the most the key spends per UTC day, micro-USDC as a string | 429 `key_spend_cap` |
| `total_cap_micro` | the most it ever spends | 403 `key_total_cap` |
| `allowed_models` | the catalogue ids that may answer; null for all. A request naming another is refused, and `cusp/auto` and fallbacks choose among these | 403 `model_not_allowed` (`allowed_models`) |
| `max_price` | `{ prompt, completion }` in USDC per 1M tokens, fees included; the lower of this and the request's own applies | 403 `price_above_key_limit` (`limit`, `cheapest`) |
| `backup_model` | the one model tried when the requested one is offline or over `max_price`, before the first token. It counts as allowed. `fallbacks: false` turns it off | |
| `request_cap_micro` | the most one request may cost (its worst case); providers and models that could cost more are skipped | 403 `request_cap` |
| `allowed_providers` | provider ids or names that may serve the key | 403 `provider_not_allowed` |
| `min_tier` | the lowest verification tier an endpoint may have | 403 `tier_not_allowed` |
| `rate_limit_per_min` | requests the key may start per rolling minute, 1 to 600 | 429 `agent_rate_limit` (`retry_after_s`) |
| `expires_at` | unix ms after which the key is refused | 403 `agent_expired` |
| `approval_above_micro` | a request whose worst case is above it waits for the owner's approval, then is resent once with `x-cusp-approval` | 403 `approval_required` (`approval_id`) |
| `paused` | state, not a rule: `true` stops the key at once, `false` resumes it | 403 `agent_paused` |

A key with these rules is an agent wallet; `docs/agent-wallets.md` is the full contract (routes, every refusal code, the
order of checks, approvals and the spend log). `POST /v1/agents/stop` and `/resume` stop and resume every key of the
account; `GET /v1/keys/{prefix}/activity` is a key's spend log; `GET /v1/approvals` and `POST
/v1/approvals/{id}/approve|deny` (several at once: `POST /v1/approvals/decide`) are the owner's approvals, and `POST
/v1/keys/{prefix}/allowance` lets a key spend for a while without asking. Pause, revoke and stop reach the account's Durable Object at
once, so they do not wait for the key cache. An agent its owner registered on the Solana Agent Registry runs only under the rules
whose hash the owner signed there, and can hold its budget in its own payment channel (`docs/agent-wallets.md`, "On chain").

Caps count requests still running at the most they can cost, and are checked in the account's Durable Object, where
holds are serialised, so parallel requests cannot pass them. Every refusal carries `rule`; a cap's also `cap_micro`,
`needed_micro` and `left_micro`. Answers to a key with a cap carry `cusp-key-daily-cap-micro`, `cusp-key-daily-left-micro`,
`cusp-key-total-cap-micro` and `cusp-key-total-left-micro`, after this request; a stream's headers leave before its cost
is known, so they count the most it can cost.

**Provider setup** (session of the provider's own wallet, 403 `not_your_provider` otherwise)
- `POST /v1/providers/{authority}/nodes/{signer}/cosign { message }`: returns the node's `{ signature }` (section 5), or
  409 `node_offline` or `node_too_old`, 422 `node_refused`, 504 `node_timeout`.
- `POST /v1/providers/{authority}/fund`: devnet SOL and CUSP USDC for the first stake, topped up to 0.05 SOL and 25 USDC
  from a key used for nothing else (`PROVIDER_FAUCET_KEY`; off without it). Once per wallet and once per network a day,
  10 a day in all. Errors: 429 `fund_limit`, 409 `fund_not_needed`, 503 `fund_empty` or `fund_off`. `/v1/status` reports
  `provider_faucet`, which turns `low` below 4 claims.

**Community models** (`api/src/catalog/community.ts`, `sdk/src/community.ts`). A provider can serve any model it runs,
in the catalogue or not.
- **Identity.** The model's fingerprint is the sha256 of its weights file (for a model of several files, of the sorted
  `sha256  path` lines). It takes the manifest root's place in the `ModelEntry`, the `Offer` and every receipt, so a
  buyer who has the file can compare them with `shasum -a 256`. The provider states it; CUSP does not check that the
  file is what ran, and these models get no canaries, so they stay at the `signed` tier.
- **Name.** `<handle>/<slug>`, chosen by the provider: at most 64 characters, the handle at most 24 of `[a-z0-9-]`. A
  handle belongs to the first provider that publishes under it. Catalogue authors and well-known lab names are refused.
- **Publishing.** The wallet signs two things on chain: the node's receipt key, and `register_model` (once per file)
  with `upsert_offer` for the fingerprint. The node describes the model in `NodeModel.community`: `name`, `base`,
  `architecture`, `format`, `file`, `sizeBytes` and `measured` (`tps`, `ttftMs`, `memMiB`, `at`, from a real run on that
  machine). The gateway records it only from a node whose receipt key is registered, and lists it while the wallet has
  an active offer for that file and the node was connected in the last 7 days.
- **Listing.** `cusp` adds `creator`, `fingerprint`, `base`, `format`, `file`, `size_bytes`, `quantization` and
  `measured`, and `speed` also has `label` (`Slow` under 10 tokens/s, `Steady` under 40, else `Fast`) and `source`:
  `measured` until paid requests replace it with `live`.
- **Routing.** Only a request that names the full id gets one. `cusp/auto` and model fallback never pick one, and no
  other model stands in for one: 503 when its node is away, unless the buyer lists others in `models`. Without
  `max_tokens` an answer is at most 1,024 tokens. The deadline follows the model's speed, up to 14 minutes. A request
  that fails or times out is not charged.
- `GET /v1/community/{handle}/{slug}/available?provider=`: whether a provider may publish under this name, and why not.

**Nodes**
- `GET /v1/node/connect` (WebSocket).
- `GET /v1/node/vouchers`.
- `GET /v1/node/admission?provider=`: the latest admission and canary results.

**Errors** use OpenAI's shape: `{ error: { message, type, code } }`. Status codes: 401 bad key, 402 insufficient
balance (with x402 and MPP challenges when the client asked for them), 403 a key rule refused it, 404 unknown model, 429 rate limit, 503 no
live model can take the request (`error.live_models` lists what is online).

**Limits.** Every key, account and network (an IPv4 address or an IPv6 /64) gets a rate limit, and every account a
daily spend cap that counts requests still running (429 `daily_spend_cap`, or `key_spend_cap` for a key's own cap).
Requests are capped at 1 MB (413 `body_too_large`) and `max_tokens` at the offer's `max_output`. Message content is
text only: a part with a URL would make the engine fetch it from inside the provider's network.

**Browsers.** Inference and public reads answer any origin. `/v1/auth`, `/v1/keys`, `/v1/account` and `/v1/credits` answer only the
origins in `SIGNIN_ORIGINS` and localhost; `/v1/admin` and `/v1/verifier` answer none.

## 11. Directory and data (D1)

Owned by `api/`. Other packages read it through the HTTP API, never through D1 directly.

| Table | Contents |
|---|---|
| `models` | id, manifest_root, author, licence, hf_repo, hf_commit, claim state, created |
| `providers` | authority, name, status, stake, receipt keys, last seen, operator (`cusp` for house nodes), region |
| `offers` | provider, model, prices, version, ctx, quantization, active |
| `endpoints` | provider × model live state: connected, capacity, phase, cold start, tier, score, p50/p90 ttft, tps, uptime |
| `capacity_plan`, `capacity_shed` | latest warm-capacity plan per model; requests turned away per model and minute |
| `requests_YYYYMM` | requestId, account, provider, model, cost, usage, receipt hash, tier, status, ts (one D1 database per month) |
| `accounts`, `keys`, `credits`, `channels` | account and payment state |
| `anchors`, `stats_daily`, `incidents` | evidence and status |

## 12. Supply on day one (cold start)

Users are served from the first day by house nodes run by CUSP. They are labelled `operator: cusp` and held to the
same receipts and checks:

1. A Mac node running llama.cpp with Qwen3-8B, and later Gemma 4 26B A4B.
2. A rented-GPU vLLM node with gpt-oss-20b and Gemma 4 26B A4B, which also serves as the re-execution reference.
3. A Workers AI reference adapter inside `api/`, labelled CUSP-operated. Allowed only while payments are in test
   tokens, because the Cloudflare terms forbid resale.

Outside operators join with `cusp-node` (section 5). House nodes yield routing share to admitted outside providers
at equal score and price.
