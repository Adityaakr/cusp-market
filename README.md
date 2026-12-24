# CUSP

CUSP is an open marketplace for AI inference on Solana. Developers choose, verify and pay inference providers
through one OpenAI-compatible endpoint. Providers join by running a node and posting stake on chain; no one approves
a listing. Every response carries a signed receipt naming the model that served it, with published checks behind it.
Measured performance becomes an on-chain reputation, payment runs over Solana payment channels in USDC, and a share
of each request funds the developers of the open model that served it.

**Status: devnet build in progress.** The repository is moving from CUSP's earlier forward market for inference to
the marketplace above. The contract between the packages is [`docs/spec.md`](docs/spec.md). Forward-market code that
is still here (auctions, blocks, resale) is being removed package by package. Nothing runs on mainnet. Mainnet waits
for an external audit and the owner's decision.

## Try it (devnet, test credits only)

The gateway is live at https://cusp-api.08quant.workers.dev. Open the
[playground](https://cusp-api.08quant.workers.dev/playground), sign in with a Solana wallet for starter test credits,
and send a request: the answer comes back with the serving node's signed receipt, which the page re-checks in your
browser. From code, point any OpenAI SDK at `https://cusp-api.08quant.workers.dev/v1` with a `cusp_sk_` key. Live
models today come from the CUSP-operated Workers AI node (spec section 12); outside nodes join by dialling in.

```bash
curl https://cusp-api.08quant.workers.dev/v1/models
curl https://cusp-api.08quant.workers.dev/v1/status
```

The whole stack also runs on one machine: `npm --prefix api run dev:stack` starts the gateway under `wrangler dev`,
two simulated nodes and a signed-in test key, and prints a playground link.

## Repository layout

| Path | What it is |
| --- | --- |
| `docs/spec.md` | The v2 specification: receipts, the node protocol, the public API, payments, the program, the score |
| `api/` | Gateway on Cloudflare Workers: OpenAI-compatible API, routing, node connections, receipts, payments, playground (live on devnet) |
| `node/` | `@cusp/node`: the provider node and the `cusp-node` CLI anyone can run (in progress) |
| `verifier/` | Admission, canaries, recounts, sampled re-execution, score and anchoring (in progress) |
| `protocol/` | Anchor workspace: the CUSP program (being rewritten for v2) and its LiteSVM tests |
| `sdk/` | `@cusp/sdk`: receipts, Solana Foundation payment-channel client, request auth, program client |
| `gateway/` | Reused gateway building blocks: channel admission and settlement, x402/MPP front door, metering, model registry, benchmarks, 8004 |
| `app/`, `components/`, `lib/`, `public/` | Next.js site and the product app under `/app` |
| `agents/`, `distribution/` | MCP server, Solana Agent Kit plugin, pay.sh listing and agent skill |
| `scripts/` | Local validator, harnesses, deploy and helper scripts |
| `docs/` | Spec, Solana AI stack notes, payment channels, registry, measurements, deploy, design system |

## Quick start

Requires Node.js 22 or newer.

**Site and app, local mode** (no chain; the market is simulated in the browser):

```bash
npm install
npm run dev            # http://localhost:3000, the app at http://localhost:3000/app
```

**Tests** for each package:

```bash
npm run typecheck && npm run test:cusp        # site and app
(cd sdk && npm ci && npm test)                # SDK
(cd gateway && npm ci && npm test)            # gateway
protocol/scripts/test.sh                      # program (Rust, LiteSVM); needs Rust, Anchor and the Solana CLI
```

**Localnet** (needs the Solana (Agave) CLI, and Anchor to build the program):

```bash
scripts/e2e.sh --build   # build, start a throwaway validator, run the full market cycle
npm run dev:chain        # seeded local stack plus the app in chain mode on http://localhost:3020/app
```

The program's localnet id is fixed in `declare_id!`, but its keypair is not in the repository. Without
`protocol/keys/cusp-program-keypair.json` the local scripts load the program into the validator at genesis, with the
run's deployer key as upgrade authority. With that file present they deploy it through `scripts/deploy.sh`. See
`protocol/keys/README.md`.

## The site

The marketing site is a code rebuild of the Verseo Framer template (Next.js App Router, TypeScript, and Framer Motion
through the `motion` package). The Framer projects are a design reference only; nothing here is exported from Framer.

```bash
npm run build      # production build (also type-checks)
npm run start      # serve the production build
npm run typecheck  # tsc --noEmit
```

The site and app are hosted on Cloudflare Workers (free plan) at https://cusp-app.08quant.workers.dev, deployed with
`scripts/deploy-site.sh`; the gateway is the `cusp-api` Worker. The older Vercel deployment (https://cusp-app-eight.vercel.app) stays up but gets no new
releases. See `docs/deploy.md`.

## The CUSP app (`/app`)

The product app lives under `/app`: the model catalogue (`/app/models`), market and block auctions, resale, portfolio, gateway, the provider console, each provider's trust page (`/app/providers`, Verified next to Self-reported), the network ledger (`/app/network`) and model developers. It runs in one of two modes, chosen at build time by `NEXT_PUBLIC_CUSP_MODE`.

Sign-in takes an email or a Solana wallet. An email account gets a Solana key kept in the browser; in this build no email is sent and none is verified, and the page says so. `lib/cusp/account.ts` is the seam where a real account provider plugs in.

**Local mode** (the default) needs nothing else. `npm run dev`, then open http://localhost:3000/app. The market is simulated in your browser, and your account gets demo USDC at first sign-in. Nothing touches a chain.

**Chain mode** runs every screen against the CUSP program on a local validator, with the gateway in between. One command starts all of it:

```bash
npm run dev:chain              # app on http://localhost:3020/app
PORT=3030 npm run dev:chain    # another app port
npm run dev:chain -- --build   # rebuild the program first
```

`scripts/dev-chain.sh` runs `scripts/local-stack.sh`. That script starts a fresh `solana-test-validator`, deploys the program and seeds a demo market: two labeled stub models, three providers, live blocks, an open auction and resale offers. It then starts the gateway, the provider nodes and a local faucet. Once `gateway/.local/stack/stack.json` appears, the script starts the app in chain mode. Ctrl-C stops everything. Prerequisites are those of the local stack (see `docs/protocol.md`): the Solana (Agave) CLI, plus Anchor if you pass `--build`. The root `npm install` links `@cusp/sdk` and can leave a partial `sdk/node_modules`; the scripts skip installing a package whose `node_modules` exists, so if `scripts/e2e.sh` fails creating the USDC mint, run `npm ci` in `sdk/` once.

In chain mode:

- The account key (or the local test wallet) signs real transactions, and the first sign-in funds it from the local faucet.
- Bids are committed and revealed on chain. The app acts as a keeper while it is open: it clears auctions when their reveal phase ends and settles the bids it knows about.
- Gateway requests are served by the provider nodes. Each receipt is verified in the browser with the SDK before the session key signs a voucher.
- Completions come from stub model servers and are labeled as such.

| Variable | Default | |
| --- | --- | --- |
| `NEXT_PUBLIC_CUSP_MODE` | `local` | `chain` to use the program |
| `NEXT_PUBLIC_SOLANA_RPC_URL` | `http://127.0.0.1:18899` | RPC the app reads and sends through |
| `NEXT_PUBLIC_CUSP_GATEWAY_URL` | `http://127.0.0.1:18080` | CUSP gateway |
| `NEXT_PUBLIC_CUSP_FAUCET_URL` | local stack faucet when the RPC is local, otherwise none | USDC faucet; with none, the faucet buttons are hidden |
| `NEXT_PUBLIC_CUSP_PROGRAM_ID` | the SDK's program ID | a CUSP deployment at another address |
| `NEXT_PUBLIC_CUSP_COMMIT_SECS`, `NEXT_PUBLIC_CUSP_REVEAL_SECS` | `180`, `120` | bidding and reveal phases for blocks listed from the app |

Localnet is the development default. To point the app at another cluster, set the RPC and gateway URLs, plus the program ID if that deployment uses a different one.

## Where things are

- `app/`: root layout (fonts, navigation, footer), home page, `tokens.css` and `globals.css`; `app/app/` is the product app (Satoshi, self-hosted in `app/app/fonts/`)
- `components/app/`, `lib/cusp/`: the app's screens and its client (`local.ts` in memory, `chain.ts` on the CUSP SDK)
- `protocol/`, `sdk/`, `gateway/`, `scripts/`: the CUSP program, TypeScript SDK, gateway and local stack (see `docs/protocol.md`)
- `components/ui/`: shared primitives (Button, SectionHeader, Badge, Card, Section, icons, Appear)
- `components/layout/`: Navigation (with the mobile drawer), Footer, logo
- `components/sections/`: one file per home-page section, with copy in `story/content.ts`, `faq/data.ts` and `pricing/data.ts`
- `npm run test:cusp`: unit tests for the app's math, catalogue, trust, network and account helpers, plus the copy rules in `lib/cusp/copy.test.mts` (no resale-gain or below-spot pitch, no mainnet or verified-TEE claim)
- `lib/`: site copy and navigation (`site.ts`), breakpoints and motion presets (`tokens.ts`)
- `public/template/`: assets downloaded from the template, with sources in `SOURCES.md`
- `public/llms.txt`: CUSP for agents, served at `/llms.txt`
- `agents/`, `distribution/`: how agents buy CUSP inference: a Solana Agent Kit plugin, an MCP server, a pay.sh
  listing and gate, and an agent skill (`scripts/agents-e2e.sh` runs them end to end on local validators)

See `docs/design-system.md` for the tokens, the primitives, and how to add a section. See `docs/solana-ai.md` for how
CUSP uses the Solana Foundation's AI stack (solana.ai): payment channels, x402 and MPP, pay.sh, the Agent Registry,
Confidential Compute, Agent Kit, MCP, skills and the Developer Platform API.
