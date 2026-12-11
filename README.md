# CUSP site

The marketing site for CUSP, the forward market for inference on Solana.
It is a code rebuild of the Verseo Framer template (Next.js App Router, TypeScript, and Framer Motion through the `motion` package). The Framer projects are a design reference only; nothing here is exported from Framer.

## Run it locally

Requires Node.js 20 or newer.

```bash
npm install
npm run dev
```

Then open http://localhost:3000.

Other scripts:

```bash
npm run build      # production build (also type-checks)
npm run start      # serve the production build
npm run typecheck  # tsc --noEmit
```

## The CUSP app (`/app`)

The product app lives under `/app`: market, block auctions, resale, portfolio, gateway, provider, CUSP Score and model developers. It runs in one of two modes, chosen at build time by `NEXT_PUBLIC_CUSP_MODE`.

**Local mode** (the default) needs nothing else. `npm run dev`, then open http://localhost:3000/app. The market is simulated in your browser, and a local wallet with demo USDC is created on first connect. Nothing touches a chain.

**Chain mode** runs every screen against the CUSP program on a local validator, with the gateway in between. One command starts all of it:

```bash
npm run dev:chain              # app on http://localhost:3020/app
PORT=3030 npm run dev:chain    # another app port
npm run dev:chain -- --build   # rebuild the program first
```

`scripts/dev-chain.sh` runs `scripts/local-stack.sh`. That script starts a fresh `solana-test-validator`, deploys the program and seeds a demo market: two labeled stub models, three providers, live blocks, an open auction and resale offers. It then starts the gateway, the provider nodes and a local faucet. Once `gateway/.local/stack/stack.json` appears, the script starts the app in chain mode. Ctrl-C stops everything. Prerequisites are those of the local stack (see `docs/protocol.md`): the Solana (Agave) CLI, plus Anchor if you pass `--build`.

In chain mode:

- The local wallet signs real transactions, and the first connect funds it from the local faucet.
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
- `components/sections/`: one file per home-page section; `Hero.tsx` is built, the rest are placeholders
- `lib/`: site copy and navigation (`site.ts`), breakpoints and motion presets (`tokens.ts`)
- `public/template/`: assets downloaded from the template, with sources in `SOURCES.md`

See `docs/design-system.md` for the tokens, the primitives, and how to add a section.
