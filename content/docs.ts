/**
 * Developer docs for CUSP v2. Every fact comes from docs/spec.md, node/README.md or the live API (api/); code samples
 * use `apiBase`, so they run against the gateway the site points at. Inline `code` and [links](/path) are rendered
 * by components/pages/DocPage.tsx.
 */
import { apiBase } from "@/lib/site";

export type DocBlock =
  | { h: string }
  | { p: string }
  | { ul: string[] }
  | { ol: string[] }
  | { code: string; lang: string; title?: string }
  | { table: { head: string[]; rows: string[][] } }
  | { note: string };

export type Doc = {
  slug: string;
  nav: string;
  title: string;
  description: string;
  blocks: DocBlock[];
};

const sdk = `import OpenAI from "openai";

const cusp = new OpenAI({
  baseURL: "${apiBase}/v1",
  apiKey: process.env.CUSP_API_KEY, // cusp_sk_...
});

const res = await cusp.chat.completions.create({
  model: "google/gemma-4-26b-a4b-it",
  messages: [{ role: "user", content: "Write a haiku about receipts." }],
});

console.log(res.choices[0].message.content);
const { cusp: meta } = res as any; // CUSP's own fields
console.log(meta.provider, meta.tier, meta.costMicro);`;

const python = `from openai import OpenAI
import os

client = OpenAI(base_url="${apiBase}/v1", api_key=os.environ["CUSP_API_KEY"])
res = client.chat.completions.create(
    model="google/gemma-4-26b-a4b-it",
    messages=[{"role": "user", "content": "Write a haiku about receipts."}],
)
print(res.choices[0].message.content)
print(res.model_extra["cusp"]["receipt"])`;

const curl = `curl ${apiBase}/v1/chat/completions \\
  -H "Authorization: Bearer $CUSP_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "google/gemma-4-26b-a4b-it",
       "messages": [{"role": "user", "content": "Hello"}]}'`;

export const docs: Doc[] = [
  {
    slug: "quickstart",
    nav: "Quickstart",
    title: "Quickstart",
    description: "Send your first request through CUSP with the SDK you already use.",
    blocks: [
      { p: "CUSP follows the standard chat-completions format, so the SDKs, frameworks and agents you already use work as is. Change the base URL and the key, keep the rest of your code." },
      { h: "1. Get a key" },
      {
        ol: [
          `Open the [playground](${apiBase}/playground) and sign in with a Solana wallet such as Phantom.`,
          "The first few new accounts on each network every day get starter credits, spent before anything else; anyone signed in can claim 5 USDC of free credits a day while holding less than 1. Top up any time from your wallet in CUSP USDC or Circle USDC, 1:1, on the [credits page](https://cusp.fi/app/credits).",
          "The playground creates an API key that starts with `cusp_sk_`. It is shown once and stored hashed, so copy it now.",
        ],
      },
      { code: "export CUSP_API_KEY=cusp_sk_...", lang: "sh" },
      { h: "2. Send a request" },
      { code: sdk, lang: "ts", title: "JavaScript" },
      { code: python, lang: "py", title: "Python" },
      { code: curl, lang: "sh", title: "curl" },
      { h: "3. Read what came back" },
      {
        p: "The response is a normal chat completion with one extra top-level object, `cusp`. In a stream it rides on the final usage chunk, just before `data: [DONE]`. Standard SDKs pass unknown fields through.",
      },
      {
        code: `{
  "model": "google/gemma-4-26b-a4b-it",
  "choices": [{ "message": { "role": "assistant", "content": "Receipts are signed…" } }],
  "usage": { "prompt_tokens": 14, "completion_tokens": 52 },
  "cusp": {
    "requestId": "01JG7K2W9QH4M3…",
    "provider": "EpZk…FSwJ",
    "model": "google/gemma-4-26b-a4b-it",
    "manifestRoot": "8d89…ff9f",
    "tier": "signed",
    "costMicro": 12,
    "receipt": { "receipt": { "v": 1, "engine": "workers-ai", "quantization": "mxfp4", "ttftMs": 239 }, "signature": "5e2a…" },
    "countersignature": { "billedMicro": "12", "signature": "a91c…" }
  }
}`,
        lang: "json",
        title: "Response (ids and signatures shortened)",
      },
      {
        table: {
          head: ["Field", "What it is"],
          rows: [
            ["`requestId`", "The gateway's id for this request (a ULID)"],
            ["`provider`", "The provider's authority key on Solana"],
            ["`model`, `manifestRoot`", "The model that answered and the exact set of files the node says it loaded"],
            ["`requested_model`, `fallback_reason`", "The model you asked for, and why another one answered (`null` when none did), see [Provider routing](/docs/routing)"],
            ["`tier`", "The verification tier of this answer, see [Receipts](/docs/receipts)"],
            ["`costMicro`", "What you were charged, in micro-USDC (6 decimals)"],
            ["`receipt`", "The receipt v1, signed by the node that served you"],
            ["`countersignature`", "The gateway's signature over the receipt hash and the amount billed"],
          ],
        },
      },
      { p: "`GET /v1/generation?id=<requestId>` returns the same object later, plus the anchor proof and audit result once they exist." },
      { h: "Models" },
      { code: `curl ${apiBase}/v1/models`, lang: "sh" },
      {
        p: "Model ids are `author/slug`, as on OpenRouter: `qwen/qwen3-8b`, `qwen/qwen3-4b`, `openai/gpt-oss-20b`, `google/gemma-4-26b-a4b-it`. Each entry lists its live endpoint count, price range and tiers under `cusp`. A model can be listed with no node online (`cusp.endpoints` is 0): a request for it is answered by the closest live model, unless you [turn that off](/docs/routing). `cusp/auto`, last in the list, picks the best live model for you.",
      },
      { h: "Errors" },
      {
        table: {
          head: ["Status", "Meaning"],
          rows: [
            ["401", "Missing or wrong API key"],
            ["402", "Not enough balance for the worst case of this request"],
            ["404", "Unknown model"],
            ["429", "Rate limit (per key and per IP) or daily spend cap"],
            ["503", "No live model can take this request: nothing is online, your `provider` rules (price cap, minimum tier) dropped every candidate, or you turned model fallback off. The message says which, and `error.live_models` lists the models online now"],
          ],
        },
      },
      { p: "Errors use the standard chat-completions shape: `{ error: { message, type, code } }`." },
    ],
  },
  {
    slug: "routing",
    nav: "Provider routing",
    title: "Provider and model routing",
    description: "Choose who serves each request by price, speed, reputation or name, and what happens when a model is offline.",
    blocks: [
      {
        p: "Add a `provider` object to any chat request. The field names are OpenRouter's, so existing code carries over. Prices come from each provider's offer on Solana; nothing a node says about its own price is used.",
      },
      {
        code: `await cusp.chat.completions.create({
  model: "google/gemma-4-26b-a4b-it",
  messages,
  provider: {
    sort: "latency",                   // or "price" | "throughput"
    max_price: { prompt: 0.2, completion: 0.6 }, // USD per 1M tokens
    min_tier: "signed",                // see Receipts
    allow_fallbacks: true,
  },
} as any);`,
        lang: "ts",
      },
      {
        table: {
          head: ["Field", "Effect"],
          rows: [
            ["`order`", "Try these providers first, in this order (authority key or name)"],
            ["`only`", "Use only these providers"],
            ["`ignore`", "Never use these providers"],
            ["`allow_fallbacks`", "When `false`, use one provider only, and no model you did not name"],
            ["`sort`", "`price`, `throughput` or `latency` instead of the default draw"],
            ["`max_price`", "`{ prompt, completion }` ceilings in USD per 1M tokens, fees included"],
            ["`quantizations`", "Allowed builds, for example `[\"bf16\", \"fp8\"]`"],
            ["`require_parameters`", "Only endpoints that support every parameter you sent"],
            ["`min_tier`", "Skip endpoints below this verification tier"],
          ],
        },
      },
      { h: "The default order" },
      {
        p: "Without `sort` or `order`, CUSP draws endpoints at random, weighted by score × (cheapest price / price)². Cheap, reliable endpoints win most of the traffic, newer ones still get some, and independent operators get a 25% boost over CUSP's own house nodes. Busy endpoints are weighted down.",
      },
      { p: "Endpoints that cannot fit your context, tools or JSON mode are skipped. If an endpoint fails before the first token, the request moves to the next one, unless you turned fallbacks off." },
      { h: "When a model is offline" },
      {
        p: "If no provider of your model can take the request, or the ones tried fail before the first token, CUSP sends it to another live model: the same family first, then a similar size, then the best of the rest. Your `provider` rules apply to every model tried.",
      },
      {
        p: "To choose the order yourself, name more models. They are tried before any automatic choice:",
      },
      {
        code: `await cusp.chat.completions.create({
  model: "qwen/qwen3-8b",
  models: ["google/gemma-4-26b-a4b-it", "openai/gpt-oss-20b"],
  messages,
} as any);`,
        lang: "ts",
      },
      {
        table: {
          head: ["You send", "What happens"],
          rows: [
            ["`model` alone", "That model, else the closest live one"],
            ["`models: [...]`", "Each in order, then the closest live one. OpenRouter's `route: \"fallback\"` is accepted and changes nothing"],
            ["`model: \"cusp/auto\"`", "The best live model that fits your context, tools and JSON mode, by reputation, size and price. `sort` changes what best means. Works inside `models` too"],
            ["`fallbacks: false`", "Only the models you named. If none can answer you get a 503 that lists what is live"],
            ["`provider.allow_fallbacks: false`", "The same, and only one provider is tried"],
          ],
        },
      },
      {
        p: "A switch is never hidden. The response's `model` and the signed receipt name the model that ran, and the `cusp` object says what you asked for:",
      },
      {
        code: `"model": "google/gemma-4-26b-a4b-it",
"cusp": {
  "model": "google/gemma-4-26b-a4b-it",
  "requested_model": "qwen/qwen3-8b",
  "fallback_reason": "qwen/qwen3-8b has no live provider right now",
  ...
}`,
        lang: "json",
        title: "A fallback answer (shortened)",
      },
      {
        p: "The same two values come as the headers `cusp-requested-model` and `cusp-fallback-reason`; in a stream the `cusp` object is on the final chunk. You pay the price of the model that answered: cap it with `max_price`. Model fallback happens before the first token, never in the middle of an answer.",
      },
      { h: "Comparing endpoints" },
      { code: `curl ${apiBase}/v1/models/google/gemma-4-26b-a4b-it/endpoints`, lang: "sh" },
      { p: "One row per provider endpoint, with price, quantization, context, tier, score, time to first token, tokens per second and whether it can take traffic now." },
    ],
  },
  {
    slug: "receipts",
    nav: "Receipts",
    title: "Receipts and how to check one",
    description: "What the signed receipt says, what each tier proves, and how to check it yourself.",
    blocks: [
      {
        p: "Every response comes with a receipt v1, signed with the node's receipt key and countersigned by the gateway. It names the provider, the model and its manifest root, the engine, the quantization and GPU class, hashes of your exact request and response, the token counts, timings and the offer version that priced it.",
      },
      { h: "Tiers: what each one proves, and what it does not" },
      {
        table: {
          head: ["Tier", "Applies to", "Proves", "Does not prove"],
          rows: [
            ["signed", "Every request", "The provider claimed model M with manifest R for this exact request and response, and cannot deny it", "That M ran"],
            ["metered", "Open-weight models with a pinned tokenizer", "Billing matches the visible tokens, recounted with M's tokenizer; differences are credited back", "That the tokens came from M; hidden reasoning"],
            ["audited", "Every listed endpoint", "Canary prompts the provider cannot tell from real traffic matched M's reference band over the last 7 days", "Any single request; 8-bit quantization; a provider that spots canaries"],
            ["re-executed", "Self-hosted vLLM endpoints with a calibrated band", "A secret ~2% sample of real requests, re-scored on a reference, matched M's weights under the request's seed", "Unsampled requests; fp8 against bf16; 8-bit KV cache; speculative decoding"],
            ["upstream-attested", "Providers that relay a TEE upstream", "The upstream's attested enclave signed this request and response", "The weights, unless the upstream's measurement pins them"],
          ],
        },
      },
      { note: "Named verifiers run these checks off chain. Solana stores the evidence (hourly receipt roots, daily scores) and moves the money; it does not check models itself." },
      { h: "Check a receipt in your own code" },
      {
        ol: [
          "Rebuild the message: `\"cusp.receipt.v1\\n\"` followed by the receipt as canonical JSON (keys sorted at every level, no whitespace).",
          "Check the Ed25519 signature against `receipt.signer`.",
          "Check that `signer` is a registered receipt key of `receipt.provider`: the `ReceiptKey` account at seeds `[\"rkey\", signer]` in the CUSP program.",
          "Hash your own request and the response you received and compare them with `requestHash` and `responseHash`.",
          "Compare `model` and `manifestRoot` with the listing you asked for.",
        ],
      },
      {
        code: `import { verifyReceiptV1, requestHashV1 } from "@cusp/sdk/receipt-v1";

const { receipt, manifestRoot, model } = (res as any).cusp;
const result = verifyReceiptV1(receipt, {
  model,
  manifestRoot,
  response: {
    content: res.choices[0].message.content ?? null,
    reasoning: null,
    tool_calls: null,
    finish_reason: res.choices[0].finish_reason,
  },
});
console.log(result.ok, result.checks);`,
        lang: "ts",
        title: "With the CUSP SDK (sdk/ in the repo)",
      },
      { p: "`requestHash` covers `model`, `messages`, `tools`, `tool_choice`, `response_format`, `max_tokens`, `temperature`, `top_p`, `top_k`, `seed` and `stop`, after the gateway's defaults. The gateway sets a `seed` on every request where you did not, and forwards exactly the hashed body to the node." },
      { h: "When a check fails" },
      {
        ul: [
          "Deterministic faults are not billed and suspend the endpoint: a bad signature, a wrong signer, a hash that does not match the relayed bytes, a model or manifest that does not match the listing, or usage above what was relayed.",
          "Statistical failures raise the endpoint's audit rate and lower its score.",
          "Receipt hashes are rolled into an hourly Merkle root posted on Solana, so any receipt can later be proven to be part of the record.",
        ],
      },
    ],
  },
  {
    slug: "payments",
    nav: "Payments",
    title: "Payment modes",
    description: "How buyers pay, how providers are paid, and what CUSP keeps.",
    blocks: [
      { p: "Money is USDC on Solana, counted in micro-USDC (6 decimals). Both legs run on the Solana Foundation's audited payment channels program, unchanged." },
      { h: "What a request costs" },
      { code: "cost = usage × provider price × (1 + 2% CUSP + 1% model developer + royalty)", lang: "text" },
      { p: "Providers set their own prices per 1M tokens on chain. A claimed model developer may add a royalty of 0 to 10%. Failed or empty completions cost nothing." },
      { p: "Before routing, CUSP reserves the worst case: the prompt estimate at the input price plus `max_tokens` at the output price, with fees. After the receipt it captures the actual cost and releases the rest." },
      { h: "Buyer modes" },
      {
        table: {
          head: ["Mode", "Who signs", "Limit"],
          rows: [
            ["credits", "Nobody: credits you topped up from your wallet (CUSP USDC or Circle USDC, 1:1), claimed daily, or the starter grant, spent first", "Your credits"],
            ["operator", "CUSP's operator key signs a voucher after each request, against your channel deposit. You use an API key", "Your deposit"],
            ["session", "Your own session key signs each cumulative voucher, only after checking the receipt (`x-cusp-auth`, `x-cusp-channel`, `x-cusp-voucher`)", "Whatever you signed"],
            ["x402 / MPP", "The client's own key, per the scheme, with no API key: the 402 offers CUSP USDC and Circle USDC", "Per the scheme"],
          ],
        },
      },
      { p: "Every key and IP has a rate limit, and every account a daily spend cap. `GET /v1/account` shows credits, channel, spend and limits." },
      { h: "How providers are paid" },
      {
        ul: [
          "CUSP opens one payment channel to each provider, with the provider as payee at 100%.",
          "After every response that passes the deterministic checks, the gateway signs the provider's next cumulative voucher for usage × their price and sends it over the node's connection.",
          "Settling is permissionless: the provider settles whenever they like. `GET /v1/node/vouchers` returns the latest voucher.",
        ],
      },
      { h: "How model developers are paid" },
      { p: "Each day a job moves 1% of settled usage, plus any royalty, into each model's developer vault on chain, with a usage Merkle root. See [Claim a model](/docs/claim-a-model)." },
    ],
  },
  {
    slug: "agents",
    nav: "For agents",
    title: "CUSP for agents",
    description: "Let an agent find a model, pay per request from its own wallet and check every answer.",
    blocks: [
      {
        p: "Everything an agent needs is plain HTTP and JSON: the catalogue, the routing rules, the receipts and the payment headers. No dashboard step is required once the agent holds a key or a payment channel.",
      },
      { h: "Discover" },
      {
        table: {
          head: ["Read", "What the agent gets"],
          rows: [
            [`[/llms.txt](/llms.txt)`, "The whole API in plain text, written for language models"],
            ["[/openapi.json](/openapi.json)", "An OpenAPI 3.1 description of every public endpoint"],
            ["`GET /v1/models`", "Models with live endpoint counts, cheapest price and tiers"],
            ["`GET /v1/models/{author}/{slug}/endpoints`", "Every provider endpoint: price, tier, score, latency, throughput"],
            ["`GET /v1/status`", "Whether the API, directory and payments are up"],
          ],
        },
      },
      { h: "Call with a key" },
      {
        p: "The simplest path: give the agent a `cusp_sk_` key and point its chat-completions client at CUSP (see [Quickstart](/docs/quickstart)). Put the agent's own limits in the `provider` object, for example `max_price` and `min_tier`, so it never routes above a price or below a tier.",
      },
      { h: "Pay from the agent's own wallet (session mode)" },
      {
        p: "In session mode the agent opens a Solana payment channel to CUSP and makes a fresh session key the channel's only signer. Each request carries three headers:",
      },
      {
        code: `x-cusp-channel: <channel address>
x-cusp-voucher: <base64url JSON { channel, cumulative, expiresAt, signer, signature }>
x-cusp-auth:    v1 signer=<session key> ts=<unix s> nonce=<hex> sig=<hex>`,
        lang: "text",
      },
      {
        ol: [
          "Request N carries the voucher for everything billed through request N−1.",
          "When the answer arrives, the agent checks its receipt and the `costMicro` it was billed.",
          "Only then does it sign the next cumulative voucher, for exactly that amount.",
        ],
      },
      {
        p: "CUSP can never take more than the session key signed, and its own exposure is one request. Nonces are single use, and the session key must be the channel's `authorized_signer` on chain.",
      },
      { h: "MCP server and Agent Kit plugin" },
      {
        p: "The gateway serves an MCP server at `https://api.cusp.fi/mcp` (streamable HTTP, nothing to install). It lists models, compares endpoints, prices a request before it is sent, chats with the receipt and countersignature checked, re-checks past receipts and says how to add credits. It pays from the credits of the key in its `Authorization` header; without one it offers only the tools that spend nothing. The setup for each tool is on [the agents page](/agents), and an agent can follow [/agents.md](/agents.md) on its own.",
      },
      {
        code: `claude mcp add --transport http cusp https://api.cusp.fi/mcp --header "Authorization: Bearer $CUSP_API_KEY"
codex mcp add cusp --url https://api.cusp.fi/mcp --bearer-token-env-var CUSP_API_KEY`,
        lang: "sh",
        title: "MCP server, for Claude Code and Codex (any MCP client: the same URL and header)",
      },
      {
        table: {
          head: ["MCP tool", "Does", "Needs"],
          rows: [
            ["`cusp_models`", "Live models, cheapest price, endpoint count, tiers", "Nothing"],
            ["`cusp_endpoints`", "Every provider endpoint for a model", "Nothing"],
            ["`cusp_quote`", "The most a request can cost, and every way to pay it", "Nothing"],
            ["`cusp_verify_receipt`", "Checks a receipt's signature and countersignature", "Nothing"],
            ["`cusp_receipt`", "A past request's receipt, countersignature, anchor and audit", "Nothing"],
            ["`cusp_top_up`", "The faucet, the deposit address and paying per request", "Nothing"],
            ["`cusp_chat`", "One chat completion with its receipt checked; takes the `provider` preferences", "API key"],
            ["`cusp_account`", "Credits, held and spent", "API key"],
            ["`cusp_chat_x402`", "One chat paid per request from a wallet, no key", "Local server with a wallet"],
          ],
        },
      },
      {
        p: "The same tools run locally over stdio from `agents/` in the repository (`npx tsx agents/src/mcp/server.ts`). Locally they can hold a wallet: with `CUSP_WALLET` set, `cusp_chat_x402` pays each request with x402, never above `CUSP_X402_MAX_MICRO`. Spend limits apply before each request: `CUSP_MAX_TOKENS` (default 2048) and `CUSP_BUDGET_MICRO`.",
      },
      {
        code: `import { createCuspPlugin } from "@cusp/agents/agent-kit";

const agent = new SolanaAgentKit(wallet, rpcUrl, {}).use(createCuspPlugin({ maxTokensPerRequest: 512 }));
const r = await agent.methods.cuspChat(agent, { model: "google/gemma-4-26b-a4b-it", messages });
// r.text, r.provider, r.tier, r.costMicro, r.receiptOk`,
        lang: "ts",
        title: "Solana Agent Kit plugin: actions CUSP_LIST_MODELS, CUSP_LIST_PROVIDERS, CUSP_CHAT, CUSP_GET_RECEIPT",
      },
      { note: "x402 (exact and batch settlement) and MPP sessions pay inside the HTTP request itself, with no key: call `POST /v1/chat/completions` without one and pay the 402 in CUSP USDC or Circle USDC. The reference agent `agents/examples/x402-agent.ts` does it with a spend cap and checks the receipt." },
    ],
  },
  {
    slug: "run-a-node",
    nav: "Run a node",
    title: "Run a node",
    description: "Put a GPU or a Mac on the market with one outbound connection.",
    blocks: [
      {
        p: "`cusp-node` puts the inference engine you already run on CUSP. It dials out to the gateway over one WebSocket, so you need no open port, domain or tunnel. For each request it signs a receipt with the engine's own usage numbers and keeps the vouchers you are paid with.",
      },
      { h: "Quick install" },
      {
        code: "curl -fsSL https://cusp.fi/install.sh | sh",
        lang: "sh",
        title: "macOS, Linux, or Windows through WSL",
      },
      {
        p: "The installer puts `cusp-node` in `~/.cusp` with no sudo, then runs `cusp-node quickstart`: it detects your hardware, offers to install Ollama, pulls the largest catalogue model that fits, connects and waits until the gateway sees the node. On Linux with an NVIDIA GPU it picks vLLM. For Docker, run `sh node/docker/up.sh` from a clone; for a rented GPU, the one-container image is in `node/cloud/`. The steps below do the same by hand.",
      },
      { h: "1. Run an engine" },
      { code: "llama-server -m Qwen3-8B-Q4_K_M.gguf --jinja -np 4 --port 8080", lang: "sh", title: "For example, llama.cpp" },
      {
        table: {
          head: ["Engine", "Found at", "Mapped by"],
          rows: [
            ["llama.cpp `llama-server`", ":8080", "Weights file name"],
            ["Ollama 0.5+", ":11434", "`hf.co/<repo>:<quant>` names, or `--map`"],
            ["vLLM", ":8000", "Hugging Face repo"],
            ["SGLang", ":30000", "Hugging Face repo"],
            ["LM Studio", ":1234", "`--map`"],
            ["MLX `mlx_lm.server`", "`--engine mlx`", "`--map <name>=hf:<repo>`"],
          ],
        },
      },
      { h: "2. Set up and serve" },
      {
        code: `cusp-node init --api ${apiBase}
cusp-node start`,
        lang: "sh",
        title: "With cusp-node installed (or npx tsx src/cli.ts from node/ in a clone)",
      },
      {
        ul: [
          "`init` detects your machine and engine, creates a receipt key (one per machine, stored in `~/.cusp/node/`, mode 0600), sets your provider authority and maps each local model to a pinned manifest from `GET /v1/models`.",
          "Use `--provider <pubkey>` (or later `cusp-node login --pubkey <wallet>`) to keep your authority wallet off the machine.",
          "A model that matches no manifest is not announced, and a different quantization is a different manifest, so a Q3 file never passes as Q4.",
          "`start` connects, announces your models and capacity, and serves requests.",
        ],
      },
      { h: "3. Stake, offers and admission" },
      {
        code: `cusp-node register --name <your name> --price-in 0.05 --price-out 0.20
cusp-node offer --price-in 0.05 --price-out 0.18   # re-price: a new offer version
cusp-node offer --model qwen/qwen3-8b --close      # stop offering one model`,
        lang: "sh",
        title: "Example prices, in USDC per 1M tokens",
      },
      {
        p: "`register` stakes 10 USDC (the program minimum, or `--stake`), registers this node's receipt key and posts an offer for each model it serves. `--price-cached` sets the cached-input price, which defaults to the input price. With a wallet linked by address (`--provider` or `cusp-node login --pubkey`), it prints the unsigned transactions for your wallet to sign and send. The gateway bills at the offer version posted on chain.",
      },
      {
        p: "A node that has not registered can still connect, and gets canary prompts only. New providers start on probation for 7 days, 1,000 requests and 5 distinct buyers.",
      },
      { note: "Admission results for a provider (`GET /v1/node/admission`, read by `cusp-node checks`) are not on the public API yet." },
      { h: "4. Earnings" },
      {
        code: `cusp-node status     # connection, receipt key, models, today's requests and earnings
cusp-node earnings   # vouchers received from the gateway
cusp-node settle     # settle and distribute the latest vouchers`,
        lang: "sh",
      },
      { p: "Your score per model comes from reliability, canary results, time to first token and throughput over 14 days. It decides how much traffic the default routing sends you." },
      { h: "Troubleshooting" },
      {
        table: {
          head: ["Symptom", "What to do"],
          rows: [
            ["`init` finds no engine", "Start the engine first, or point at it: `--engine <kind> --engine-url http://127.0.0.1:<port>`"],
            ["A model is not announced", "It matched no pinned manifest. Map it with `--map <engine-model>=<cusp-id>`; a different quantization is a different manifest"],
            ["The node never shows as connected", "Run `cusp-node status`. The node needs outbound HTTPS (port 443) to the gateway, nothing inbound"],
            ["Connected but no paid traffic", "Register with an offer for each model (`cusp-node register`). Routing also favours a better price and score"],
            ["Requests fail with `model_not_loaded`", "The engine answered 404 for the model. Load it in the engine; the request moves to another node meanwhile"],
            ["Anything else", "`cusp-node doctor` checks this machine, the engines, the background service and the gateway connection in one pass"],
          ],
        },
      },
    ],
  },
  {
    slug: "claim-a-model",
    nav: "Claim a model",
    title: "Claim a model",
    description: "Model developers receive 1% of every request served on their weights.",
    blocks: [
      {
        p: "Every model on CUSP maps to a manifest: one Hugging Face repo pinned at one commit, with every weight shard, tokenizer file and chat template by hash. Each manifest has a developer vault on Solana. 1% of the spend on that model flows into it every day, claimed or not.",
      },
      { h: "How a claim works" },
      {
        ol: [
          "Commit a `cusp.json` file to the model's own Hugging Face repo, naming your payout wallet and an optional royalty.",
          "CUSP's claim verifier checks the file against the repo and attests the claim on chain.",
          "Anyone can challenge the claim during a 7-day window.",
          "After the window, anyone can finalize it. Your payout wallet can then withdraw from the vault and set the royalty.",
        ],
      },
      {
        code: `{
  "schema": "cusp.claim/1",
  "payout": "<your Solana wallet>",
  "royalty_bps": 500
}`,
        lang: "json",
        title: "cusp.json",
      },
      { h: "What you receive" },
      {
        ul: [
          "1% of every request served on your weights (`dev_share_bps` 100), paid by the buyer on top of the provider's price.",
          "An optional royalty of 0 to 10% (`royalty_bps` 0 to 1000) that you set once claimed.",
          "Unclaimed vaults keep accruing; funds that stay unclaimed are swept to an open-weights pool that pays claimed models.",
        ],
      },
      { note: "Quantized builds are their own manifests with a pointer to the base model. Which claim wins across builds, and the final royalty ceiling, are still being decided." },
    ],
  },
];

export const docIntro = {
  title: "CUSP docs",
  description:
    "Call open models through one API, check what served each answer, run a node or claim the models you trained.",
};
