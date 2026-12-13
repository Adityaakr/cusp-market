# CUSP

CUSP is a forward market and spot marketplace for open-weight inference on Solana. Providers sell blocks of tokens
for a future delivery month in sealed-bid auctions and post a USDC bond against delivery. Buyers hold the claims,
redeem them through an OpenAI-compatible gateway with payment-channel vouchers, or resell them. The program settles
what was delivered, refunds what was missed and pays the penalty from the bond.

Nothing in this repository is deployed on mainnet. Localnet is the development default, and the mainnet launch
checklist is in `docs/mainnet-readiness.md`.

## Repository layout

| Path | What it is |
| --- | --- |
| `app/`, `components/`, `lib/`, `public/` | Next.js site: the marketing pages and the product app under `/app` |
| `protocol/` | Anchor workspace: the CUSP program and its LiteSVM tests |
| `sdk/` | `@cusp/sdk`: typed TypeScript client, voucher and receipt crypto, gateway sessions |
| `gateway/` | OpenAI-compatible gateway, provider node, stub models, registry, metering and benchmarks |
| `indexer/` | Yellowstone to Carbon to Postgres indexer with a read API (M8 prototype) |
| `agents/` | `@cusp/agents`: Solana Agent Kit plugin, MCP server and pay.sh house buyer for agents buying inference |
| `distribution/` | pay.sh gate config, pay-skills listing, agent skill and Solana MCP source entry |
| `scripts/` | local validator, local stack, end-to-end run, deploy and helper scripts |
| `spikes/` | time-boxed experiments (drand time-lock for sealed bids) |
| `docs/` | protocol guide, mainnet readiness, Solana AI, indexer, registry, measurements, design system |
| `content/` | site content notes |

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
`npm run deploy:cf`. The older Vercel deployment (https://cusp-app-eight.vercel.app) stays up but gets no new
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
