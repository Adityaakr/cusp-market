# @cusp/sdk

The TypeScript client for CUSP, the open marketplace for AI inference. One OpenAI-compatible endpoint in front of
providers anyone can run: choose a provider, check which model served each request from its signed receipt, and pay
per request. The contract between packages is [docs/spec.md](../docs/spec.md).

The gateway runs on Solana devnet: `https://api.cusp.fi` (`CUSP_API_URL`).

## Entry points

| Import | What | Runs on |
|---|---|---|
| `@cusp/sdk/api` | `CuspApi`: typed client for the public HTTP API (spec section 10), chat with checked receipts | browser, Node, Workers (fetch only) |
| `@cusp/sdk/response` | `checkCompletion`, `checkChunks`, `checkCuspMeta`, `hashedRequestFor`: buyer-side receipt checks | anywhere (@noble only) |
| `@cusp/sdk/assemble` | `ChatAssembler`, `assembleChunks`: rebuild the answer the provider signed from stream chunks | anywhere |
| `@cusp/sdk/session` | `CuspSession`: session mode on your own leg-1 payment channel, receipt before voucher | anywhere (@noble only) |
| `@cusp/sdk/receipt-v1` | Receipt v1 and countersignature types, signing and `verifyReceiptV1` (spec section 4) | anywhere |
| `@cusp/sdk/receipt-verify` | `verify(receipt, response)`: every check on an answer offline, in plain words, signed timing included | anywhere (@noble only) |
| `@cusp/sdk/receipt-cli` | `cusp-receipt verify <request id \| file>`: the same checks from a shell, reading Solana devnet | Node |
| `@cusp/sdk/node-protocol` | Node-to-gateway WebSocket frames and the signed hello (spec section 5) | anywhere |
| `@cusp/sdk/payment-channels` | Solana Foundation payment channels: decode, every instruction, the 50-byte voucher | web3.js |
| `@cusp/sdk/program` | Generated client for the CUSP program v2 (spec section 8) | web3.js |
| `@cusp/sdk/agent-registry` | Solana Agent Registry (8004) cards and readings | web3.js |

The package ships TypeScript source. Use a bundler-style resolver: Next.js with `transpilePackages: ["@cusp/sdk"]`,
Vite, or `tsx` in Node.

## Ten lines: pay for an answer and check it

```ts
import { CuspApi } from "@cusp/sdk/api";

const cusp = new CuspApi({ apiKey: process.env.CUSP_API_KEY });
const r = await cusp.chatStream(
  { model: "google/gemma-4-26b-a4b-it", messages: [{ role: "user", content: "Name one prime number." }], max_tokens: 64 },
  (c) => process.stdout.write(String(c.choices?.[0]?.delta?.content ?? "")),
);
console.log(r.cusp?.provider, r.cusp?.tier, r.cusp?.costMicro, r.check.ok);
```

No key yet? [`examples/signin.ts`](examples/signin.ts) signs in with a fresh Solana key, claims the daily credit
faucet when no starter credits came, and creates one. The runnable examples:

| File | Shows |
|---|---|
| [`examples/signin.ts`](examples/signin.ts) | Wallet sign-in, starter or faucet credits, an API key |
| [`examples/chat.ts`](examples/chat.ts) | Streamed chat with every receipt check printed |
| [`examples/openai.ts`](examples/openai.ts) | The OpenAI SDK with `baseURL`, then `checkChunks` on its chunks |
| [`examples/session.ts`](examples/session.ts) | Session mode on your own channel |

```sh
npx tsx examples/signin.ts > .env.cusp && set -a && . ./.env.cusp && set +a
npx tsx examples/chat.ts
```

## What `check.ok` means

Every chat answer carries a `cusp` object (on the body, or on the final usage chunk of a stream):
`{ requestId, provider, model, manifestRoot, tier, costMicro, receipt, countersignature }`. The checks are:

- the provider's receipt v1 signature, and that it names the provider, model, manifest and request id the gateway
  reported;
- **request**: the receipt's request hash equals the hash of the body you sent. The gateway fills `seed` and
  `max_tokens` when you set none; the receipt's signed `sampling` says which, and fields you did set are taken from
  your body (`hashedRequestFor`);
- **response**: the receipt's response hash equals the hash of the answer you received, reassembled from the chunks;
- the gateway's countersignature over this receipt, and that it billed what the `cusp` object says.

Passing gives the `signed` tier: the provider claimed this model and manifest for this exact request and answer, and
cannot deny it. It does not prove that the model ran. Higher tiers (`metered`, `audited`, `re-executed`) come from
the verifier and are listed per endpoint (spec section 6).

## Checking any answer: `verify` and `cusp-receipt`

```ts
import { verify } from "@cusp/sdk/receipt-verify";
const v = verify(completion, undefined, { request }); // or a stream's chunks, the cusp object, a generation record, a receipt
for (const c of v.checks) console.log(c.status, c.label, c.says);
```

Every receipt from a current node signs `timing` (received, first token, last token) and the gateway signs its own
clock for the same request (`timingStatement`); `verify` checks both and that the node's times fit inside the
gateway's. From a shell: `npx tsx src/receipt-cli.ts verify <request id | file.json>` reads the evidence from
`GET /v1/generation` and the key registration and anchored root from Solana devnet, and exits 1 if any check fails.

Options: `gatewayKey` pins the countersigning key, `strict: true` throws `CuspCheckError` instead of returning a
failed check. `checkChunks(chunks, { request })` and `checkCompletion(body, { request })` do the same checks on
output from any client, such as the OpenAI SDK.

## Choosing a provider

`chat` takes OpenRouter's `provider` object: `order`, `only`, `ignore`, `allow_fallbacks`, `sort`
(`price` | `throughput` | `latency`), `max_price`, `quantizations`, `require_parameters`, `min_tier`.

When no provider of `model` can answer, the gateway sends the request to the closest live model. `models: [...]` sets
your own order, `model: "cusp/auto"` leaves the choice to the gateway, and `fallbacks: false` allows only the models you
named. `result.cusp.requested_model` and `fallback_reason` declare a switch, and the receipt names the model that ran.
The check accepts another model only if you allowed it and the gateway declared it (`answeringModel`); an undeclared
switch fails `model` and `request`.

`cusp.endpoints("google/gemma-4-26b-a4b-it")` lists every endpoint with price split, quantization, tier, score, TTFT and
throughput.

## Payment modes

| Mode | How | Client |
|---|---|---|
| `credits` | Starter test credits on wallet sign-in, spent first | `CuspApi` with an API key |
| `operator` | API key; CUSP's operator key signs vouchers on your channel, capped at the deposit | `CuspApi` with an API key |
| `session` | Your session key signs each cumulative voucher after checking the last receipt | `CuspSession` |

### Session mode

```ts
import { CuspSession } from "@cusp/sdk/session";

const session = new CuspSession({ channel, sessionKey, depositMicro: 5_000_000n, maxPerRequestMicro: 50_000n });
const r = await session.chat({ model: "google/gemma-4-26b-a4b-it", messages });
```

Request N carries a voucher for exactly what was billed through N−1 (`x-cusp-voucher`, base64url JSON), with
`x-cusp-channel` and an `x-cusp-auth` request signature by the same key (owner = channel). After each answer the
session checks the receipt, the countersignature, the channel and that the cumulative grew by exactly the bill, and
only then accepts it into the next voucher. A failed check halts the session, so it signs nothing more. Keep state
across restarts with a `SessionStore`; `session.voucher()` is the voucher for everything accepted, for closing.

## Units

| Quantity | Type | Unit |
|---|---|---|
| Money | `bigint` or decimal string | micro-USDC (6 decimals) |
| Prices | decimal string in the API | USDC per 1M tokens |
| Fees | `number` | basis points |

## Tests

```sh
npm test          # unit tests, no network
npx tsc --noEmit
```
