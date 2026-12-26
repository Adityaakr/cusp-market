/**
 * Developer docs for CUSP v2. Every fact comes from docs/spec.md, node/README.md or the live API (api/); code samples
 * use `apiBase`, so they run against the gateway the site points at. Inline `code` and [links](/path) are rendered
 * by components/pages/DocPage.tsx.
 */
import { claudeMcp, curlCall, curlQuote, pyCall, tsCall } from "@/components/developers/samples";
import { apiBase } from "@/lib/site";
import { developerDocs } from "./developer-docs";
import { providerDocs } from "./provider-docs";

/** What a sample needs to run in scripts/test/samples-live.mts: `true` a key at most, `x402` a wallet, `session` a
 *  channel. `manual` is type-checked only: it moves a deposit. */
export type LiveSample = true | "x402" | "session" | "manual";

export type DocBlock =
  | { h: string }
  | { p: string }
  | { ul: string[] }
  | { ol: string[] }
  | { code: string; lang: string; title?: string; live?: LiveSample }
  | { table: { head: string[]; rows: string[][] } }
  | { note: string };

/** Live panels a page can place under a heading (components/developers/widgets.tsx). The markdown twins skip them. */
export type DocWidget = "catalogue" | "cost" | "receipt" | "x402" | "session";

export type Doc = {
  slug: string;
  nav: string;
  title: string;
  description: string;
  blocks: DocBlock[];
  /** Widget by heading: shown after that heading's first paragraph. The key "" is the text before the first heading. */
  widgets?: Record<string, DocWidget>;
};

const corePages: Doc[] = [
  {
    slug: "quickstart",
    nav: "Quickstart",
    title: "Quickstart",
    description: "A key and a first answer in about a minute, with the client you already use.",
    blocks: [
      { p: "CUSP follows the standard chat-completions format. Change the base URL and the key, and keep the rest of your code." },
      { h: "1. Get a key" },
      {
        ol: [
          "Open [API keys](/app/keys) and sign in with a passkey, your email or a Solana wallet. No transaction, no fee.",
          "Claim 5 USDC of free credits on [Credits](/app/credits), or top up in USDC.",
          "Create a key and copy it. It is shown once.",
        ],
      },
      { code: "export CUSP_API_KEY=cusp_sk_...", lang: "sh", title: "Shell" },
      { h: "2. Send a request" },
      { code: tsCall(), lang: "ts", title: "TypeScript", live: true },
      { code: pyCall(), lang: "py", title: "Python", live: true },
      { code: curlCall(), lang: "sh", title: "curl", live: true },
      { code: claudeMcp(), lang: "sh", title: "MCP" },
      { p: "The SDKs are `npm install openai` and `pip install openai`. MCP is for agents: [the server page](/docs/mcp) has the line for each client." },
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
    "costMicro": "12",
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
      { h: "No key yet?" },
      { p: "Send the same request without one. The answer is a `402` with the exact price of your request and how to pay it from a wallet; nothing is charged. See [Pay per request](/docs/x402)." },
      { code: curlQuote(), lang: "sh", title: "Price a request", live: true },
      { h: "Next" },
      {
        ul: [
          "[Models and prices](/docs/models): what is live now, and what a workload costs.",
          "[API reference](/docs/api): parameters, limits and error codes.",
          "[Provider routing](/docs/routing): pick by price, speed or tier, and set fallbacks.",
          "[Receipts](/docs/receipts): check what served each answer.",
        ],
      },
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
        code: `import OpenAI from "openai";

const cusp = new OpenAI({ baseURL: "${apiBase}/v1", apiKey: process.env.CUSP_API_KEY });

const res: any = await cusp.chat.completions.create({
  model: "google/gemma-4-26b-a4b-it",
  messages: [{ role: "user", content: "Say hello in five words." }],
  provider: {
    sort: "latency", // or "price", "throughput"
    max_price: { prompt: 0.2, completion: 0.6 }, // USD per 1M tokens
    min_tier: "signed", // see Receipts
    allow_fallbacks: true,
  },
} as any);
console.log(res.cusp.provider, res.cusp.costMicro);`,
        lang: "ts",
        title: "TypeScript",
        live: true,
      },
      {
        code: `import os
from openai import OpenAI

cusp = OpenAI(base_url="${apiBase}/v1", api_key=os.environ["CUSP_API_KEY"])

res = cusp.chat.completions.create(
    model="google/gemma-4-26b-a4b-it",
    messages=[{"role": "user", "content": "Say hello in five words."}],
    extra_body={"provider": {
        "sort": "latency",  # or "price", "throughput"
        "max_price": {"prompt": 0.2, "completion": 0.6},  # USD per 1M tokens
        "min_tier": "signed",  # see Receipts
        "allow_fallbacks": True,
    }},
)
print(res.model_extra["cusp"]["provider"], res.model_extra["cusp"]["costMicro"])`,
        lang: "py",
        title: "Python",
        live: true,
      },
      { code: curlCall({ provider: { sort: "latency", max_price: { prompt: 0.2, completion: 0.6 }, min_tier: "signed" } }), lang: "sh", title: "curl", live: true },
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
      { h: "Thinking" },
      { p: "Qwen3 thinks before it answers, and the thinking counts as output: a short question can spend a minute or more and a couple of thousand tokens thinking. Turn it off for quick answers with `reasoning: { effort: \"none\" }` (also accepted: `reasoning: { enabled: false }`, `reasoning_effort: \"none\"`, `chat_template_kwargs: { enable_thinking: false }`). CUSP then adds Qwen3's own `/no_think` switch to the end of your last user message, so it works on every engine a provider runs, and the signed request includes it; the SDK's checks know the rule. `low`, `medium` and `high` leave thinking on. gpt-oss always thinks: give it room (leave `max_tokens` out, or 1,024 or more) or stream. Gemma does not think." },
      {
        code: `curl -N ${apiBase}/v1/chat/completions \\
  -H "Authorization: Bearer $CUSP_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "qwen/qwen3-8b",
    "messages": [{"role": "user", "content": "Say hello in five words."}],
    "reasoning": {"effort": "none"},
    "stream": true
  }'`,
        lang: "sh",
        title: "Qwen3 without thinking, streamed",
        live: true,
      },
      { h: "When a model is offline" },
      {
        p: "If no provider of your model can take the request, or the ones tried fail before the first token, CUSP sends it to another live model: the same family first, then a similar size, then the best of the rest. Your `provider` rules apply to every model tried.",
      },
      {
        p: "To choose the order yourself, name more models. They are tried before any automatic choice:",
      },
      {
        code: `curl ${apiBase}/v1/chat/completions \\
  -H "Authorization: Bearer $CUSP_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "qwen/qwen3-8b",
    "models": ["google/gemma-4-26b-a4b-it", "openai/gpt-oss-20b"],
    "messages": [{"role": "user", "content": "Say hello in five words."}],
    "reasoning": {"effort": "none"}
  }'`,
        lang: "sh",
        title: "Your own fallback order",
        live: true,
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
    widgets: { "See one checked": "receipt" },
    blocks: [
      {
        p: "Every response comes with a receipt v1, signed with the node's receipt key and countersigned by the gateway. It names the provider, the model and its manifest root, the engine, the quantization and GPU class, hashes of your exact request and response, the token counts, timings and the offer version that priced it.",
      },
      { h: "See one checked" },
      { p: "This is a real request. Your browser checks its signatures here, with the same code the SDK uses, and reads the hourly root from Solana. Change a value and see which signature breaks, or paste a request id of your own." },
      { h: "Tiers: what each one proves, and what it does not" },
      { p: "These are the definitions. [How verification works](/verification) shows which checks run today, on which providers, and what is still coming." },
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
        code: `import OpenAI from "openai";
import { checkCompletion } from "@cusp/sdk/response";

const cusp = new OpenAI({ baseURL: "${apiBase}/v1", apiKey: process.env.CUSP_API_KEY });
const request = {
  model: "google/gemma-4-26b-a4b-it",
  messages: [{ role: "user" as const, content: "Name one prime number." }],
};

const res = await cusp.chat.completions.create(request);
const result = checkCompletion(res, { request });
console.log(result.ok);
for (const c of result.checks) console.log(c.ok ? "ok  " : "FAIL", c.name);`,
        lang: "ts",
        title: "With the CUSP SDK",
        live: true,
      },
      { code: `curl -s "${apiBase}/v1/generation?id=01MAK36WMDB4ARA4C9M0AMJNSF"`, lang: "sh", title: "Fetch a past receipt", live: true },
      { p: "`checkCompletion` covers steps 1, 2, 4 and 5 for the answer you hold. Step 3 reads one account on Solana. [Install the SDK](/docs/sdk) from the repository." },
      { p: "`requestHash` covers `model`, `messages` (with the `/no_think` switch when you turned a model's thinking off), `tools`, `tool_choice`, `response_format`, `max_tokens`, `temperature`, `top_p`, `top_k`, `seed` and `stop`, after the gateway's defaults. The gateway sets a `seed` on every request where you did not, and forwards exactly the hashed body to the node." },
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
      { h: "Connect over MCP" },
      { p: "The gateway serves an MCP server, so most agents need one line and no code. The agent can list models, price a request before sending it, chat with the receipt checked, and re-check past receipts. [MCP server](/docs/mcp) has the line for each client and every tool." },
      { code: claudeMcp(), lang: "sh", title: "Claude Code" },
      { h: "Pay without a key" },
      {
        table: {
          head: ["Way", "How it works", "Guide"],
          rows: [
            ["Pay per request", "The `402` names the price; the agent's wallet signs one USDC transfer", "[Pay per request](/docs/x402)"],
            ["Session", "One deposit; the agent signs for each request only after its receipt checks out", "[Payment sessions](/docs/sessions)"],
          ],
        },
      },
      { h: "Solana Agent Kit" },
      {
        code: `import { createCuspPlugin } from "@cusp/agents/agent-kit";

const agent = new SolanaAgentKit(wallet, rpcUrl, {}).use(createCuspPlugin({ maxTokensPerRequest: 512 }));
const r = await agent.methods.cuspChat(agent, { model: "google/gemma-4-26b-a4b-it", messages });
// r.text, r.provider, r.tier, r.costMicro, r.receiptOk`,
        lang: "ts",
        title: "Actions: CUSP_LIST_MODELS, CUSP_LIST_PROVIDERS, CUSP_CHAT, CUSP_GET_RECEIPT",
      },
      { p: "The plugin runs from `agents/` in the repository. The agent's wallet signs in for its own key; the plugin sends no transaction." },
      { note: "Handing this to an agent? Give it [/agents.md](/agents.md). It has the steps, the checks and the safety rules in one file." },
    ],
  },
  ...providerDocs,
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

/** Reading order: the sidebar groups (DocPage.tsx) and the previous and next links follow it. */
const ORDER = ["quickstart", "models", "api", "routing", "receipts", "sdk", "mcp", "agents", "credits", "x402", "sessions", "payments"];
const rank = (d: Doc) => (ORDER.includes(d.slug) ? ORDER.indexOf(d.slug) : ORDER.length);

export const docs: Doc[] = [...corePages, ...developerDocs].sort((a, b) => rank(a) - rank(b));

export const docIntro = {
  title: "CUSP docs",
  description:
    "The open market for verifiable AI inference on Solana. Call open models through one API, check the receipt on every answer, run a node or claim the models you trained.",
  /** Under the intro on /docs and in /docs.md. */
  checks: "[How verification works](/verification): check a real receipt in your browser, down to the root on Solana, and see what each check proves.",
};
