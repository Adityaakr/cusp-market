/**
 * The developer half of the docs: models and prices, the API reference, the SDK, MCP, credits and keys, pay per
 * request, and sessions. content/docs.ts holds the other pages and joins them. Facts come from api/src (parameters,
 * limits, error codes), sdk/src and the live API; scripts/test/samples-live.mts runs every sample marked `live`.
 */
import { claudeMcp, cloneSdk, codexMcp, curlCall, curlQuote, exampleModel, geminiMcp, mcpJson, mcpUrl, pyStream, tsStream, x402Run } from "@/components/developers/samples";
import { apiBase } from "@/lib/site";
import type { Doc } from "./docs";

const v1 = `${apiBase}/v1`;

export const developerDocs: Doc[] = [
  {
    slug: "models",
    nav: "Models and prices",
    title: "Models and prices",
    description: "What is live now, what it costs and how fast it answers, read from the network as you open this page.",
    widgets: { "": "catalogue", "What a workload costs": "cost" },
    blocks: [
      { p: "Prices are per 1M tokens in USDC and include every fee: the provider's price, 2% for CUSP and 1% for the model's developer. First token and speed are the serving node's own median over its recent requests." },
      { h: "What a workload costs" },
      { p: "Pick a request shape. The figures are the live prices above times the tokens, for 1,000 requests." },
      { h: "Read the same data" },
      { code: `curl -s ${v1}/models`, lang: "sh", title: "Every model", live: true },
      { code: `curl -s ${v1}/models/${exampleModel}/endpoints`, lang: "sh", title: "Every provider of one model", live: true },
      {
        table: {
          head: ["Field", "What it is"],
          rows: [
            ["`id`", "`author/slug`, the value you send as `model`"],
            ["`context_length`", "The most the model supports. A provider may serve less: see its endpoint row"],
            ["`cusp.endpoints`", "Endpoints that can take traffic now. 0 means listed, with nobody serving it"],
            ["`cusp.pricing`", "The cheapest live price, fees included; `null` when nobody serves it"],
            ["`cusp.speed`", "First token and tokens per second of the fastest live endpoint; `null` before it is measured"],
            ["`cusp.manifests`", "The exact files a provider must load, pinned to a Hugging Face commit"],
            ["`cusp.tiers`", "How far answers are checked, see [Receipts](/docs/receipts)"],
            ["`cusp.supports`", "Tools, JSON mode and reasoning"],
            ["`cusp.community`", "`true` on a model a provider publishes from its own machine, see below"],
          ],
        },
      },
      { h: "Community models" },
      { p: "Providers can also publish a model they run themselves, under their own handle: `<handle>/<model>`. Send that id as `model`, like any other. Only its provider serves it. `cusp/auto` never picks one, no fallback leads to one, and if its provider is offline the request fails with `no_provider_available` and costs nothing." },
      {
        table: {
          head: ["Field", "What it is"],
          rows: [
            ["`cusp.creator`", "Who publishes it: `handle`, `provider` (wallet) and `name`"],
            ["`cusp.fingerprint`", "The sha256 of the weights file, as the provider states it. Every receipt carries it as `manifestRoot`"],
            ["`cusp.speed`", "`tps_p50` with a `label` (Slow, Steady or Fast) and its `source`: measured on the provider's machine, or live requests"],
            ["`cusp.quantization`, `cusp.base`, `cusp.file`", "What the provider says the file is"],
          ],
        },
      },
      { p: "Many run on a personal computer, so check the speed and set a client timeout to match, or stream." },
      { p: "`cusp/auto` is not a model: it asks the gateway to pick the best live one for each request. The answer and its receipt name the model that ran, and you pay that model's price." },
    ],
  },
  {
    slug: "api",
    nav: "API reference",
    title: "API reference",
    description: "Every endpoint a developer calls: parameters, answers, limits and error codes.",
    blocks: [
      { p: `The base URL is \`${v1}\`. Send your key as \`Authorization: Bearer cusp_sk_...\`. The catalogue, receipts and status need no key. The whole API is also an [OpenAPI 3.1 file](/openapi.json).` },
      { h: "POST /v1/chat/completions" },
      { p: "Create a chat completion. The body is the standard chat-completions format." },
      { code: curlCall(), lang: "sh", title: "curl", live: true },
      {
        table: {
          head: ["Parameter", "Type", "Notes"],
          rows: [
            ["`model`", "string", "`author/slug`, or `cusp/auto`"],
            ["`messages`", "array", "`system`, `developer`, `user`, `assistant` or `tool`. Text only"],
            ["`models`", "array", "Your own fallback order, tried before any automatic choice"],
            ["`max_tokens`", "integer", "Also `max_completion_tokens`. It sets the most a request can cost"],
            ["`stream`", "boolean", "Server-sent events. Add `stream_options: { include_usage: true }`"],
            ["`temperature`, `top_p`, `top_k`", "number", "0 to 2, 0 to 1, 0 to 1000"],
            ["`stop`", "string or array", "Up to 16 strings"],
            ["`seed`", "integer", "The gateway sets one when you do not; the receipt carries it"],
            ["`tools`, `tool_choice`", "array, string", "Function tools. `none`, `auto`, `required` or one function"],
            ["`response_format`", "object", "`text`, `json_object` or `json_schema`"],
            ["`provider`", "object", "Who may serve it, see [Provider routing](/docs/routing)"],
            ["`fallbacks`", "boolean", "`false` allows only the models you named"],
          ],
        },
      },
      { p: "`n` above 1, `logit_bias`, `functions`, audio and images are refused with `unsupported_parameter` or `invalid_messages`, never ignored." },
      { h: "Streaming" },
      { p: "Tokens arrive as they are made. The `cusp` object, with the receipt, is on the final usage chunk, just before `data: [DONE]`." },
      { code: tsStream(), lang: "ts", title: "TypeScript", live: true },
      { code: pyStream(), lang: "py", title: "Python", live: true },
      { code: curlCall({ stream: true }), lang: "sh", title: "curl", live: true },
      { h: "GET /v1/models" },
      { p: "Every listed model with live endpoint count, cheapest price and tiers. No key. See [Models and prices](/docs/models)." },
      { h: "GET /v1/models/{author}/{slug}/endpoints" },
      { p: "One row per provider endpoint: price, build, context, tier, score, first token, speed, and `routable` with the `reason` when it is not." },
      { h: "GET /v1/generation" },
      { p: "A past request by id: status, tokens, cost, the receipt and countersignature, then the anchor proof and any audit once they exist. No key, so anyone you give the id to can check it." },
      { code: `curl -s "${v1}/generation?id=01MAK36WMDB4ARA4C9M0AMJNSF"`, lang: "sh", title: "A real request", live: true },
      { h: "GET /v1/account" },
      { p: "Credits, what is held for running requests, and what was spent. With an API key, `key` also has its rules, what it spent and what is left, so an agent can read its own limits." },
      { code: `curl -s ${v1}/account -H "Authorization: Bearer $CUSP_API_KEY"`, lang: "sh", title: "Balance", live: true },
      { code: `curl -s "${v1}/account/usage?limit=5" -H "Authorization: Bearer $CUSP_API_KEY"`, lang: "sh", title: "Latest requests", live: true },
      { p: "`/v1/account/usage` lists requests newest first. `limit` goes up to 200; pass the last row's `created_at` as `before` for the next page." },
      { h: "Payment channel" },
      { p: "Pay from your own wallet through a Solana payment channel instead of credits. `POST /v1/account/channel/open` with `depositMicro` returns an unsigned transaction: your wallet signs and sends it, then the same call with `{ channel }` attaches the channel to your account. Without `signer` CUSP signs a voucher for exactly what each request cost, so the deposit is at most 5 USDC; with `signer` (your session key) you sign the vouchers yourself. `/topup` returns another transaction to sign; `/close` has CUSP settle what was billed and return the rest of the deposit to your wallet. CUSP never sees your wallet's key." },
      { code: `curl -s -X POST ${v1}/account/channel/open -H "Authorization: Bearer $CUSP_API_KEY" -H "content-type: application/json" -d '{"depositMicro":"2000000"}'`, lang: "sh", title: "Open a channel (sign the transaction it returns)" },
      { h: "Keys, credits and status" },
      {
        table: {
          head: ["Endpoint", "Does", "Needs"],
          rows: [
            ["`GET /v1/keys`", "Your keys: name, prefix, rules, spend, last use", "wallet session"],
            ["`POST /v1/keys`", "Create one from `{ name }` and any [rules](/docs/credits#spending-rules). Shown once", "wallet session"],
            ["`PATCH /v1/keys/{prefix}`", "Change its name or rules, within 30 seconds", "wallet session"],
            ["`DELETE /v1/keys/{prefix}`", "Revoke one. It stops working at once", "wallet session"],
            ["`POST /v1/credits/faucet`", "5 USDC of free credits a day, while you hold under 1", "wallet session"],
            ["`GET /v1/credits/deposit`", "Where to send a top-up, per accepted coin", "nothing"],
            ["`POST /v1/credits/deposit`", "Credit a sent top-up from `{ signature }`", "key or session"],
            ["`GET /v1/account/deposits`", "Past top-ups, newest first", "key or session"],
            ["`GET /v1/status`", "Components, live endpoints per model, the last hour", "nothing"],
            ["`GET /v1/network/stats`", "Requests, tokens, supply, and time to first token (network and fastest route)", "nothing"],
            ["`GET /v1/stats`", "Every figure of the [stats page](/stats): all time, 30 and 7 days, per day, users apart from CUSP", "nothing"],
          ],
        },
      },
      { p: "A wallet session comes from signing one message: [Credits and keys](/docs/credits) shows the calls." },
      { h: "Response headers" },
      { p: "The main receipt values also come as headers, so a proxy can log them without reading the body: `cusp-request-id`, `cusp-provider`, `cusp-tier`, `cusp-cost-micro`, and, after a fallback, `cusp-requested-model` and `cusp-fallback-reason`." },
      { p: "A key with a spending cap also gets `cusp-key-daily-cap-micro`, `cusp-key-daily-left-micro`, `cusp-key-total-cap-micro` and `cusp-key-total-left-micro`. A stream's headers leave before its cost is known, so they count the most it can cost." },
      { h: "Limits" },
      {
        table: {
          head: ["Limit", "Value"],
          rows: [
            ["Requests per key", "120 a minute"],
            ["Requests per account, over all keys", "240 a minute"],
            ["Writes per IP address", "300 a minute"],
            ["Reads per IP address", "1,200 a minute"],
            ["Spend per account", "1 USDC a day"],
            ["Spend per key", "The key's own [rules](/docs/credits#spending-rules)"],
            ["Active keys", "20"],
            ["Body size", "1 MB"],
          ],
        },
      },
      { h: "Error codes" },
      { p: "Errors use the standard shape, `{ error: { message, type, code } }`. Branch on `code`; `message` is for people and may change." },
      {
        table: {
          head: ["Status", "`code`", "What to do"],
          rows: [
            ["400", "`invalid_parameter`, `invalid_messages`, `invalid_body`", "Fix the field the message names"],
            ["400", "`unsupported_parameter`", "Drop it; the message says which"],
            ["401", "`invalid_api_key`", "Use a valid key, or create a new one"],
            ["402", "`insufficient_balance`", "Add credits, or lower `max_tokens`. `needed_micro` and `available_micro` say by how much"],
            ["402", "(body has `x402Version`)", "You sent no key: pay the request, or add one. See [Pay per request](/docs/x402)"],
            ["403", "`model_not_allowed`", "This key may not use that model. Pick from `error.allowed_models`"],
            ["403", "`price_above_key_limit`", "Every provider costs more than this key pays. `error.cheapest` is the best price now"],
            ["403", "`key_total_cap`", "The key spent its total cap. Its owner can raise it"],
            ["404", "`model_not_found`", "Pick an id from `GET /v1/models`"],
            ["429", "`rate_limited`", "Wait a minute, then retry with backoff"],
            ["429", "`key_spend_cap`, `daily_spend_cap`", "The key's or the account's cap for today. It resets at 00:00 UTC; `left_micro` says what is left"],
            ["503", "`no_provider_available`", "Pick from `error.live_models`, or loosen your `provider` rules"],
            ["503", "`chain_unavailable`", "Solana RPC is down: pay per request waits, keys still work"],
          ],
        },
      },
    ],
  },
  {
    slug: "sdk",
    nav: "TypeScript SDK",
    title: "TypeScript SDK",
    description: "Any chat-completions client works. This one also checks the receipt on every answer.",
    blocks: [
      { p: "Keep the client you have if you only need answers. Use `@cusp/sdk` when your code should check each receipt before it trusts the answer, pay from its own wallet, or read the market." },
      { h: "Install" },
      { code: cloneSdk, lang: "sh", title: "From the repository" },
      { p: "The package ships TypeScript. Run it with `tsx`, or add it to a bundler that reads TypeScript (in Next.js, `transpilePackages: [\"@cusp/sdk\"]`). It is not on npm yet." },
      { h: "Chat with the receipt checked" },
      {
        code: `import { CuspApi } from "@cusp/sdk/api";

const cusp = new CuspApi({ apiKey: process.env.CUSP_API_KEY });

const r = await cusp.chat({
  model: "${exampleModel}",
  messages: [{ role: "user", content: "Name one prime number." }],
  max_tokens: 64,
});

console.log(r.completion.choices[0]?.message.content);
console.log(r.check.ok); // signature, request, response and bill all match
for (const c of r.check.checks) console.log(c.ok ? "ok  " : "FAIL", c.name);`,
        lang: "ts",
        title: "chat.ts",
        live: true,
      },
      { p: "`r.check` compares the receipt with the request you sent and the answer you received, on your machine. Pass `strict: true` to the constructor to throw instead of returning a failed check. `chatStream(request, onChunk)` does the same for a stream." },
      { h: "Check answers from another client" },
      {
        code: `import OpenAI from "openai";
import { checkCompletion } from "@cusp/sdk/response";

const cusp = new OpenAI({ baseURL: "${v1}", apiKey: process.env.CUSP_API_KEY });
const request = {
  model: "${exampleModel}",
  messages: [{ role: "user" as const, content: "Name one prime number." }],
  max_tokens: 64,
};

const res = await cusp.chat.completions.create(request);
const check = checkCompletion(res, { request });
console.log(check.ok, check.cusp?.tier, check.cusp?.costMicro);`,
        lang: "ts",
        title: "check.ts",
        live: true,
      },
      { h: "Read the market" },
      {
        code: `import { CuspApi } from "@cusp/sdk/api";

const cusp = new CuspApi();
for (const m of await cusp.models()) {
  if (!m.cusp.pricing.prompt) continue; // nobody serves it now
  const [best] = await cusp.endpoints(m.id);
  console.log(m.id, m.cusp.pricing.prompt, m.cusp.pricing.completion, best?.ttft_p50_ms);
}`,
        lang: "ts",
        title: "market.ts",
        live: true,
      },
      { h: "Entry points" },
      {
        table: {
          head: ["Import", "For"],
          rows: [
            ["`@cusp/sdk/api`", "`CuspApi`: the whole HTTP API, typed, with checked chat"],
            ["`@cusp/sdk/response`", "`checkCompletion`, `checkChunks`: check any client's answers"],
            ["`@cusp/sdk/receipt-v1`", "Receipt types, hashing and `verifyReceiptV1`"],
            ["`@cusp/sdk/x402`", "`X402Client`: [pay per request](/docs/x402) with a hard cap"],
            ["`@cusp/sdk/x402-session`", "`X402Session`: [one deposit, many requests](/docs/x402), no key"],
            ["`@cusp/sdk/session`", "`CuspSession`: [payment sessions](/docs/sessions)"],
            ["`@cusp/sdk/buyer`", "`CuspBuyer`: the logic behind the [MCP tools](/docs/mcp), with a budget"],
          ],
        },
      },
    ],
  },
  {
    slug: "mcp",
    nav: "MCP server",
    title: "MCP server",
    description: "Give Claude Code, Codex, Cursor or any MCP client the open-model market as tools.",
    blocks: [
      { p: `The server is hosted at \`${mcpUrl}\`. There is nothing to install and no state to keep. Your key pays from your credits; without one the agent can still list models, compare providers, price a request and check receipts.` },
      { h: "1. Set your key" },
      { code: "export CUSP_API_KEY=cusp_sk_...", lang: "sh", title: "From cusp.fi/app/keys" },
      { h: "2. Add the server" },
      { code: claudeMcp(), lang: "sh", title: "Claude Code" },
      { code: codexMcp(), lang: "sh", title: "Codex" },
      { code: mcpJson(false), lang: "json", title: "Cursor" },
      { code: geminiMcp(), lang: "sh", title: "Gemini CLI" },
      { code: mcpJson(true), lang: "json", title: "Any MCP client" },
      { h: "3. Ask for something" },
      { code: 'Use the cusp tools: list the live models, then ask the cheapest one to "say hello in five words" and show me the receipt.', lang: "text", title: "Prompt" },
      { p: "It works when the agent reports the model, the provider, the tier `signed`, the cost, and `receiptOk: true`." },
      { h: "Check the server by hand" },
      {
        code: `curl -s ${mcpUrl} \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
        lang: "sh",
        title: "List the tools",
        live: true,
      },
      { h: "Tools" },
      {
        table: {
          head: ["Tool", "Does", "Needs"],
          rows: [
            ["`cusp_models`", "Live models, cheapest price, endpoint count, tiers", "nothing"],
            ["`cusp_endpoints`", "Every provider of a model: price, tier, score, speed", "nothing"],
            ["`cusp_providers`", "Who is in the directory, who is online now, and what they serve", "nothing"],
            ["`cusp_quote`", "The most a request can cost, before it is sent", "nothing"],
            ["`cusp_verify_receipt`", "Checks a receipt's signature and countersignature", "nothing"],
            ["`cusp_receipt`", "A past request's receipt, anchor proof and audit", "nothing"],
            ["`cusp_top_up`", "How to add credits", "nothing"],
            ["`cusp_chat`", "One chat completion, its receipt checked", "key"],
            ["`cusp_account`", "Credits available, held and spent", "key"],
            ["`cusp_budget`", "What the key may still spend, its owner's rules, and every refusal code", "key"],
            ["`cusp_approval`", "Whether the owner has approved a request the key asked about, and why not", "key"],
            ["`cusp_chat_x402`", "One chat paid from the agent's own wallet", "a wallet, local server only"],
            ["`cusp_session_chat`", "One chat paid from a deposit the agent made once", "a wallet and a session cap, local server only"],
            ["`cusp_session_status`", "The session's deposit, spend and what is left", "a wallet and a session cap, local server only"],
            ["`cusp_session_refund`", "Closes the session and returns the unused deposit", "a wallet and a session cap, local server only"],
          ],
        },
      },
      { h: "Spending" },
      { p: "The hosted server caps each chat at 4,096 output tokens, and an account at 1 USDC a day. To set your own budget, run the same tools locally from `agents/` in the repository with `CUSP_MAX_TOKENS` and `CUSP_BUDGET_MICRO`; both are checked before every request." },
      { note: "Give each agent its own key. You can see when it was last used and revoke it alone, on the [keys page](/app/keys)." },
    ],
  },
  {
    slug: "credits",
    nav: "Credits and keys",
    title: "Credits and keys",
    description: "Sign in with a wallet, get free credits, top up in USDC and create keys, in the app or in code.",
    blocks: [
      { p: "Credits are a USDC balance on your account. Each request is charged to them after it ends, for the tokens it used. A request that fails or comes back empty costs nothing." },
      { h: "1. Sign in" },
      { p: "Open [API keys](/app/keys) and sign in with a passkey, your email or a Solana wallet. There is no transaction and no fee." },
      { h: "2. Get credits" },
      {
        table: {
          head: ["Way", "Amount", "How"],
          rows: [
            ["Free credits", "5 USDC a day", "One button on [Credits](/app/credits), while you hold under 1 USDC. Up to 10 wallets a day per network"],
            ["Top up", "0.01 to 1,000 USDC", "One transfer of CUSP USDC or Circle USDC from your wallet, credited 1:1"],
          ],
        },
      },
      { h: "3. Create a key" },
      { p: "A key starts with `cusp_sk_` and is shown once; CUSP stores only its hash. Make one per app or agent, so you can revoke it alone." },
      { code: "export CUSP_API_KEY=cusp_sk_...", lang: "sh", title: "Shell" },
      { h: "Spending rules" },
      { p: "A key can carry its own limits, so an agent can spend on its own without being able to overspend. Set them on [API keys](/app/keys), try them in the [builder](/agents/buy#budget), or send them to `POST` or `PATCH /v1/keys`." },
      {
        table: {
          head: ["Rule", "Field", "What it does"],
          rows: [
            ["Spending cap", "`daily_cap_micro`, `total_cap_micro`", "Requests stop at the cap, per UTC day or for good. In micro-USDC, as a string: `\"500000\"` is 0.50 USDC"],
            ["Allowed models", "`allowed_models`", "Only these answer. `cusp/auto` picks among them"],
            ["Maximum price", "`max_price`", "`{ prompt, completion }` in USDC per 1M tokens, fees included. A provider that costs more is never used"],
            ["Backup model", "`backup_model`", "Answers when the model asked for is offline or over the maximum price"],
          ],
        },
      },
      {
        code: `curl -s -X PATCH ${v1}/keys/<key prefix> \\
  -H "Authorization: Bearer $CUSP_SESSION" -H "content-type: application/json" \\
  -d '{"daily_cap_micro":"500000","total_cap_micro":"5000000","max_price":{"completion":0.4}}'`,
        lang: "sh",
        title: "Change a key's rules",
      },
      { p: "A rule you leave out stays as it was; `null` removes it. CUSP checks the rules on every request, counting the ones still running, and says which rule refused it. Only your wallet session can change them, never the key itself." },
      { h: "Do it all in code" },
      { p: "An agent or a CI job can do the same with its own wallet. This signs in, claims the free credits when it can, and prints a key:" },
      { code: `${cloneSdk}\nnpx tsx examples/signin.ts`, lang: "sh", title: "Sign in from a script" },
      { p: "The calls are `POST /v1/auth/challenge` with your address, an Ed25519 signature over the message it returns, `POST /v1/auth/verify` for a session, then `POST /v1/credits/faucet` and `POST /v1/keys`." },
      { h: "How a request is charged" },
      {
        ol: [
          "Before routing, CUSP holds the most the request can cost: your prompt plus `max_tokens`, at the price with fees.",
          "The provider answers and signs a receipt with the real token counts.",
          "CUSP charges the actual cost and releases the rest of the hold.",
        ],
      },
      { p: "So a large `max_tokens` can be refused with `insufficient_balance` even when the answer would have been short. Set it to what you need." },
    ],
  },
  {
    slug: "x402",
    nav: "Pay per request",
    title: "Pay per request, no key",
    description: "Send a request without a key, get its price back, pay it with one USDC transfer.",
    widgets: { "": "x402" },
    blocks: [
      { p: "A request with no key is not refused: it is priced. The `402` answer lists what this exact request can cost at most, in which coins, and where to pay. This is the x402 standard, so any x402 client that supports Solana can do it." },
      { h: "1. Ask for the price" },
      { code: curlQuote(), lang: "sh", title: "No key, nothing is paid", live: true },
      { p: "Each entry in `accepts` is one way to pay. `amount` is in micro-USDC: `25` is 0.000025 USDC. A lower `max_tokens` lowers it." },
      { h: "2. Pay and get the answer" },
      { p: "Your wallet signs one transfer of that amount and sends it with the same request. CUSP pays the network fee, so the wallet needs USDC and no SOL." },
      {
        code: `import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { X402Client } from "@cusp/sdk/x402";

const wallet = JSON.parse(readFileSync(process.env.CUSP_WALLET!, "utf8"));
const client = new X402Client({
  payer: Keypair.fromSeed(Uint8Array.from(wallet).slice(0, 32)),
  maxTotalMicro: 10_000n, // never pays more than 0.01 USDC in total
});

const r = await client.chat({
  model: "${exampleModel}",
  messages: [{ role: "user", content: "Name one prime number." }],
  max_tokens: 64,
});

console.log(r.completion.choices[0]?.message.content);
console.log(r.paidMicro, r.payment?.transaction, r.check.ok);`,
        lang: "ts",
        title: "With the CUSP SDK",
        live: "x402",
      },
      { code: x402Run, lang: "sh", title: "With the reference agent" },
      { h: "3. Check what you paid for" },
      { p: "The `200` carries the answer, the `cusp` receipt, and a `PAYMENT-RESPONSE` header with the transaction signature. The client above checks the receipt against the request it sent; `r.check.ok` is the result." },
      { h: "Many requests from one deposit" },
      { p: "An agent that makes more than a few calls should not send a transaction for each. A session deposits once, then every request is paid with a signature and charged what its answer cost. What you do not use goes back to your wallet." },
      {
        code: `import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { X402Session } from "@cusp/sdk/x402-session";

const wallet = JSON.parse(readFileSync(process.env.CUSP_WALLET!, "utf8"));
const session = new X402Session({
  payer: Keypair.fromSeed(Uint8Array.from(wallet).slice(0, 32)),
  depositMicro: 50_000n, // 0.05 USDC, the most this session can spend
});

for (const question of ["Name one prime number.", "Name another."]) {
  const r = await session.chat({
    model: "${exampleModel}",
    messages: [{ role: "user", content: question }],
    max_tokens: 64,
  });
  console.log(r.completion.choices[0]?.message.content, r.chargedMicro, r.check.ok);
}

console.log((await session.refund()).refundedMicro);`,
        lang: "ts",
        title: "One deposit, then a signature per request",
        live: "manual",
      },
      { p: "CUSP signs the running total, so the most you can lose is the deposit: keep it small. The client checks every charge against its receipt and stops for good at the first one that does not match. If you want your own key to sign each total, only after you have seen the receipt, use a [payment session](/docs/sessions)." },
      { h: "Which way to pay" },
      {
        table: {
          head: ["Way", "Best for", "Transactions"],
          rows: [
            ["[API key](/docs/credits)", "Apps and most agents", "None: charged to your credits"],
            ["Pay per request (`exact`)", "One call from a wallet, no account", "One transfer per request, at the quoted price"],
            ["Pay per request (`upto`)", "One call with a long or uncertain answer", "Two per request, sent by CUSP: you pay what the answer cost"],
            ["Deposit once (`batch-settlement`)", "An agent with a wallet making many calls", "One to open, one to close"],
            ["[Payment session](/docs/sessions)", "Many calls, where only your key may sign a payment", "One to open, one to close"],
          ],
        },
      },
      { note: "With `exact` you pay the most the request can cost at its `max_tokens`, not the tokens used. For long or uncertain answers, `upto` (`new X402Client({ ..., scheme: \"upto\" })`), a session or a key is cheaper." },
    ],
  },
  {
    slug: "sessions",
    nav: "Payment sessions",
    title: "Payment sessions",
    description: "Deposit once, then pay each request with a signature your code gives only after checking the receipt.",
    widgets: { "": "session" },
    blocks: [
      { p: "A session is a Solana payment channel from your wallet to CUSP. You deposit once. Each request is paid by a voucher: a signed total of what you have accepted so far. Closing the channel returns what is left." },
      { h: "Who can take what" },
      {
        ul: [
          "CUSP can never take more than the last voucher you signed.",
          "You sign for a request only after its receipt checks out, so CUSP is owed at most one request.",
          "Signing uses a session key, not your wallet key. It can do nothing but sign vouchers for this channel.",
        ],
      },
      { h: "1. Open a channel" },
      { p: "Make a session key, then open the channel from your wallet with that key as its only signer. The `402` for any request carries CUSP's terms: who the channel pays and how long its closing period is. The wallet needs USDC for the deposit and about 0.005 SOL." },
      {
        code: `import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { openIx, sendAndConfirmTransaction, Transaction } from "@cusp/sdk/payment-channels";
import { DEFAULT_ASSETS } from "@cusp/sdk/x402";

const read = (file: string) => Keypair.fromSeed(Uint8Array.from(JSON.parse(readFileSync(file, "utf8"))).slice(0, 32));
const wallet = read(process.env.CUSP_WALLET!);
const sessionKey = read(process.env.CUSP_SESSION_KEY!);
const rpc = new Connection(process.env.SOLANA_RPC_URL!, "confirmed");

// Any request without a key answers 402 with the session terms.
const res = await fetch("${v1}/chat/completions", {
  method: "POST",
  body: JSON.stringify({ model: "cusp/auto", messages: [{ role: "user", content: "hi" }], max_tokens: 16 }),
});
const offer = /request="([^"]+)"/.exec(res.headers.get("www-authenticate") ?? "")![1]!;
const terms = JSON.parse(Buffer.from(offer, "base64url").toString());

const { ix, channel } = openIx({
  payer: wallet.publicKey,
  rentPayer: wallet.publicKey,
  payee: new PublicKey(terms.recipient),
  mint: new PublicKey(DEFAULT_ASSETS[0]!), // CUSP USDC
  authorizedSigner: sessionKey.publicKey,
  salt: BigInt(Date.now()),
  openSlot: BigInt(await rpc.getSlot("confirmed")),
  deposit: 1_000_000n, // 1 USDC
  gracePeriod: terms.methodDetails.gracePeriodSeconds,
  splits: terms.methodDetails.distributionSplits.map((s: { recipient: string; shareBps: number }) => ({ recipient: new PublicKey(s.recipient), bps: s.shareBps })),
});
await sendAndConfirmTransaction(rpc, new Transaction().add(ix), [wallet]);
console.log(channel.toBase58());`,
        lang: "ts",
        title: "open.ts",
        live: "manual",
      },
      { p: "`SOLANA_RPC_URL` is any RPC for the cluster that `GET /v1/account` names. Install the SDK [from the repository](/docs/sdk) first." },
      { h: "2. Pay from it" },
      {
        code: `import { readFileSync } from "node:fs";
import { seedFromSecretKey } from "@cusp/sdk/receipt-v1";
import { CuspSession } from "@cusp/sdk/session";

const key = JSON.parse(readFileSync(process.env.CUSP_SESSION_KEY!, "utf8"));
const session = new CuspSession({
  channel: process.env.CUSP_CHANNEL!, // opened with this key as its signer
  sessionKey: seedFromSecretKey(key),
  maxPerRequestMicro: 50_000n,
});

const r = await session.chat({
  model: "${exampleModel}",
  messages: [{ role: "user", content: "Name one prime number." }],
  max_tokens: 64,
});
console.log(r.completion.choices[0]?.message.content);
console.log((await session.current()).acceptedMicro);`,
        lang: "ts",
        title: "session.ts",
        live: "session",
      },
      { p: "If a receipt or a bill is wrong, the session throws, signs nothing more, and stays stopped. `session.voucher()` is the voucher for everything accepted so far." },
      { h: "3. Close it" },
      { p: "Send `requestCloseIx(channel, wallet.publicKey)` from the same module. CUSP settles your last voucher and the rest of the deposit goes back to your wallet. If CUSP does not answer within the closing period, anyone can finish the close." },
      { h: "On the wire" },
      {
        table: {
          head: ["Header", "Carries"],
          rows: [
            ["`x-cusp-channel`", "The channel address"],
            ["`x-cusp-voucher`", "Base64url JSON: channel, cumulative amount, expiry, signer, signature"],
            ["`x-cusp-auth`", "The session key's signature over this request, with a timestamp and a nonce used once"],
          ],
        },
      },
      { p: "Clients that speak MPP open the same kind of channel from the `WWW-Authenticate: Payment` challenge in a [402](/docs/x402)." },
    ],
  },
];
