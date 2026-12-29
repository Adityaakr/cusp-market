<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/cusp-mark-white.svg">
    <img src="public/brand/cusp-mark.svg" alt="CUSP" width="64">
  </picture>
</p>

<h1 align="center">CUSP</h1>

<p align="center"><strong>The open market for verifiable AI inference on Solana</strong><br>Every answer signed by its provider and anchored on Solana.</p>

<p align="center">
  <a href="https://github.com/Adityaakr/cusp-market/actions/workflows/bench.yml"><img src="https://github.com/Adityaakr/cusp-market/actions/workflows/bench.yml/badge.svg" alt="bench"></a>
  <img src="https://img.shields.io/badge/network-Solana%20devnet-9945FF" alt="Network: Solana devnet">
  <img src="https://img.shields.io/badge/status-beta-orange" alt="Status: beta">
</p>

<p align="center">
  <a href="https://cusp.fi">Site</a> ·
  <a href="https://cusp.fi/app">App</a> ·
  <a href="https://cusp.fi/docs">Docs</a> ·
  <a href="https://cusp.fi/verification">How verification works</a> ·
  <a href="https://cusp.fi/stats">Stats</a> ·
  <a href="https://cusp.fi/status">Status</a> ·
  <a href="https://api.cusp.fi/v1/models">API</a> ·
  <a href="docs/spec.md">Spec</a>
</p>

CUSP is one standard chat-completions API in front of an open network of inference providers. Anyone with a GPU or a Mac can
run a node and serve open models; no one approves a listing. Developers and agents choose providers by price, speed
and reputation. Each answer comes back with a receipt signed by the node that served it, naming the model, and each
request is paid in USDC over Solana payment channels. One percent of every payment is set aside for the developers of
the model that answered, who claim it by committing a small file to the model's Hugging Face repo.

> [!NOTE]
> CUSP is in beta on Solana devnet. Payments use devnet USDC (CUSP USDC or Circle USDC) and free credits, and nothing runs on mainnet. Mainnet
> waits for an external audit and the owner's decision. What the roadmap lists under Building does not run yet.

## How it works

```mermaid
flowchart LR
    buyer["Developer or agent"]
    gw["CUSP gateway<br/>chat-completions API, routing"]
    nd["cusp-node<br/>in front of vLLM, SGLang,<br/>llama.cpp, Ollama or MLX"]
    ver["Verifier<br/>canaries, recounts,<br/>re-execution, scores"]
    prog[("CUSP program<br/>stake, receipt keys,<br/>offers, score roots")]
    pc[("Payment channels<br/>USDC vouchers")]

    buyer -- "request + API key or voucher" --> gw
    gw -- "answer + receipt + countersignature" --> buyer
    nd -- "outbound WebSocket:<br/>answer + signed receipt" --> gw
    gw -- "request" --> nd
    ver -- "checks" --> nd
    ver -- "tiers, scores, receipt roots" --> prog
    nd -- "register, price" --> prog
    gw -- "voucher after each checked answer" --> pc
    pc -- "settle" --> nd
```

1. A provider runs `cusp-node` next to its inference engine. The node dials out to the gateway, so it needs no open
   port, domain or tunnel. On chain it posts a stake, its receipt key and a price per model.
2. A developer or agent sends an ordinary chat completion. The gateway picks a provider by score and price, or by the
   rules in the request's `provider` object.
3. The node signs a receipt over the request, the response and the engine's token counts. The gateway countersigns it
   and returns it in a top-level `cusp` object.
4. Once the receipt checks out, the gateway signs the provider's next cumulative voucher. Providers settle whenever
   they choose.
5. The verifier tests endpoints off chain and posts what it finds to the program, where anyone can read it.

## Quickstart for developers

Get a key: open the [playground](https://api.cusp.fi/playground) and sign in with a Solana wallet.
The first few new accounts per network each day get starter credits, and anyone signed in can claim free daily credits
on the credits page. Create a `cusp_sk_` key there. Then point the SDK or agent you already use at CUSP (drop-in: change the base URL):

```ts
import OpenAI from "openai";
const cusp = new OpenAI({ baseURL: "https://api.cusp.fi/v1", apiKey: process.env.CUSP_API_KEY });
const res = await cusp.chat.completions.create({ model: "google/gemma-4-26b-a4b-it", messages: [{ role: "user", content: "Hello" }] });
```

`res.cusp` holds the provider, tier, cost, receipt and countersignature. With curl:

```bash
curl https://api.cusp.fi/v1/chat/completions \
  -H "Authorization: Bearer $CUSP_API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"google/gemma-4-26b-a4b-it","messages":[{"role":"user","content":"Hello"}],"provider":{"sort":"price"}}'

curl https://api.cusp.fi/v1/models   # catalogue, live endpoints, prices, tiers (no key needed)
```

Any live model works: change the id. `/v1/models` lists them with prices and measured speed, and the
[docs](https://cusp.fi/docs/quickstart) have a picker that writes these samples for the one you choose.

Give each agent its own key, with rules CUSP enforces: a spending cap per day and in total, allowed models, a maximum
price and a backup model. Set them on the [API keys](https://cusp.fi/app/keys) page.

Streaming, tools and JSON mode work as in any standard chat-completions API, and provider preferences follow OpenRouter's `provider`
object, plus `min_tier`. Qwen3 thinks before it answers; `"reasoning": {"effort": "none"}` turns that off for a quick answer. Agents can read [`llms.txt`](https://cusp.fi/llms.txt) and the
[OpenAPI spec](https://cusp.fi/openapi.json), or use the MCP server and Agent Kit plugin in
[`agents/`](agents/README.md).

## Run a node

```bash
curl -fsSL https://cusp.fi/install.sh | sh             # installs cusp-node, then runs quickstart
cusp-node login --pubkey <your wallet address>                               # your wallet is the provider; its key stays off the node
cusp-node register --name <your name> --price-in 0.05 --price-out 0.20       # 10 USDC stake, receipt key, an offer per model
```

The installer works on macOS, on Linux, and on Windows through WSL. It installs into `~/.cusp` with no sudo.
`quickstart` detects your hardware and the models you already have, or offers to install Ollama and pull the largest
catalogue model that fits, and waits until the gateway sees the node. Any other chat model you run can join under your
own name, however slow: `cusp-node models publish <file or name>`. The prices above are examples, in USDC per 1M tokens. With a wallet linked by
address, `register` prints transactions for your wallet to sign. For Docker, run `sh node/docker/up.sh`. For a rented
GPU, one container runs vLLM and the node together (`node/cloud/`). See the
[Run a node guide](https://cusp.fi/docs/run-a-node).

## Receipts and verification

Every response carries a receipt v1: canonical JSON over the request hash, response hash, model, pinned weights
manifest, token counts and timings, signed with Ed25519 by the node's receipt key. The gateway countersigns it. Anyone
can check both signatures, and that the hashes match the bytes they sent and received
([`@cusp/sdk`](sdk/) does this in a few lines).

A valid signature only proves who made the claim. Each endpoint therefore carries a tier that says how far its claim
has been tested, and each tier has a stated limit:

| Tier | What it shows | What it does not prove |
| --- | --- | --- |
| `signed` | The provider claimed model M for this exact request and response | That M ran |
| `metered` | Billing matches the visible tokens, recounted with M's tokenizer | That the tokens came from M |
| `audited` | Hidden canary prompts matched M's reference band over 7 days | Any single request |
| `re-executed` | A secret sample of about 2% of real requests matched M's weights on a reference machine | Requests outside the sample |
| `upstream-attested` | A TEE upstream's attested enclave signed the request and response | Anything outside that enclave |

The verifier runs these checks off chain. Solana stores the evidence (receipt roots, daily scores) and moves the money;
it does not check models itself. Live endpoints are `signed` today, while the verifier and anchoring are being built.
See [spec section 6](docs/spec.md).

## Repository

| Path | What it is |
| --- | --- |
| [`api/`](api/) | The gateway on Cloudflare Workers: chat-completions API, routing, node connections, receipts, payments, playground |
| [`node/`](node/) | `cusp-node`, the provider node and CLI, with the installer, Docker setup, desktop tray app and one-container cloud GPU image (`node/cloud/`) |
| [`sdk/`](sdk/) | `@cusp/sdk`: API client (`CuspApi`), payment sessions (`CuspSession`), receipt checks, payment-channel and program clients |
| [`agents/`](agents/) | MCP server and Solana Agent Kit plugin, both on the public API, plus the pay.sh house buyer |
| [`protocol/`](protocol/) | The CUSP program (Anchor): providers, stake, receipt keys, offers, model entries, score roots |
| [`verifier/`](verifier/) | Admission, canaries, token recounts, sampled re-execution, scores and anchoring |
| [`bench/`](bench/) | `cusp-bench`: replays traffic against an engine or the gateway and reports speed, correctness and cost |
| [`gateway/`](gateway/) | Shared gateway pieces: channel admission and settlement, the x402 and MPP front door, the model registry |
| `app/`, `components/`, `lib/`, `content/`, `public/` | The website, docs and status page, and the product app at `/app` (Next.js) |
| [`distribution/`](distribution/) | The pay.sh listing, agent skill and Solana MCP source entry |
| [`docs/`](docs/) | The [specification](docs/spec.md), deployment, provider journey, payment channels and measurements |

## Develop

Requires Node.js 22 or newer.

```bash
npm install && npm run dev               # site and app on http://localhost:3000
npm --prefix api run dev:stack           # gateway, a house and a community node on stub engines, and a signed-in key
```

Each package has its own tests:

```bash
npm run typecheck && npm run test:cusp   # site and app
npm --prefix api test                    # gateway
npm --prefix node test                   # node
npm --prefix sdk test                    # SDK
npm --prefix verifier test               # verifier
npm --prefix agents test                 # MCP server and Agent Kit plugin
protocol/scripts/test.sh                 # program; needs Rust, Anchor and the Solana CLI
```

Deployment is described in [`docs/deploy.md`](docs/deploy.md).

## Roadmap

### Live on devnet

- The chat-completions gateway with routing, streaming, starter credits and API keys
- Signed and countersigned receipts on every response
- `cusp-node` with the one-line installer, Docker and the cloud GPU image
- Provider stake, receipt keys and offers on the v2 program
- The MCP server and Agent Kit plugin
- Payment without a key on the public endpoint: x402 `exact`, `upto` and one-deposit sessions with refunds, and MPP sessions

### Building

- The verifier's `metered`, `audited` and `re-executed` tiers, and hourly receipt roots on chain
- Admission results on the public API
- Session-mode payments from the buyer's own channel

### Later

- Mainnet, after an external audit
- Scores mirrored to the Solana Agent Registry
- Routing rules written in plain words

## Contributing

Issues and pull requests are welcome. [`docs/spec.md`](docs/spec.md) is the contract between the packages, so a
change to receipts, the node protocol, the API or the program starts there. Keep commits small, run the tests of the
packages you touch, and never commit a key: keypair files stay out of the repository.

## Security

Please do not report a vulnerability in a public issue: [`SECURITY.md`](SECURITY.md) says how to report one privately,
what is in scope and which versions get fixes.

