# Deploying the site and app

The Next.js site and the app under `/app` are hosted on Cloudflare Workers (free plan), and so is the gateway
(`cusp-api`, section below). The same code still builds on
Vercel, where an older deployment keeps serving, but nothing new is released there.

## What runs on a server

Every page is prerendered at build time, so serving one costs a static file read:

- the site pages and the app's section pages are static;
- block and provider pages are one prerendered shell each (`/app/blocks/_`, `/app/providers/_`). `next.config.ts`
  rewrites every `/app/blocks/<id>` and `/app/providers/<id>` to that shell, and the page reads the id from the URL in
  the browser (`components/app/ShellRoute.tsx`). They used to render on the server for every request.

The market data itself lives in the browser (local mode) or comes from Solana RPC and the CUSP gateway (chain mode),
so no page fetches data on the server.

Two routes run code per request, both small:

| Route | Work |
| --- | --- |
| `GET /api/gateway` | Returns the gateway's public key. Cacheable for 5 minutes when `CUSP_GATEWAY_SECRET` pins the key. |
| `POST /api/gateway/v1/chat/completions` | Checks one voucher signature and signs one receipt, with the runtime's native Ed25519 (`lib/cusp/ed25519-native.ts`). |

Native Ed25519 matters on the Workers free plan, which allows 10 ms of CPU per request. Measured on an M-series Mac,
the pure-JS signer took about 18 ms for the first signature in a fresh isolate (it builds lookup tables) and about
1 ms after that; WebCrypto took about 1.6 ms the first time and 0.1 ms after that.

There is no image optimisation (the app uses no `next/image`), no middleware, and no server-side polling. The app
polls Solana RPC from the browser in chain mode.

## Cloudflare Workers (free plan)

| | |
| --- | --- |
| Worker | `cusp-app`, config in `wrangler.jsonc` |
| URL | https://cusp.fi (app at https://cusp.fi/app); Workers custom domains `cusp.fi` and `www.cusp.fi`. Pages on `www.cusp.fi` and the old `cusp-app.08quant.workers.dev` answer 301 to cusp.fi (`next.config.ts`); static files such as `/install.sh` are served on every hostname |
| Adapter | `@opennextjs/cloudflare`, config in `open-next.config.ts` |
| Bindings | `ASSETS` only. No R2, KV, D1, Durable Objects or Images, so nothing needs a paid plan or a card |
| Worker size | about 1.9 MiB gzipped (free limit 3 MiB): `npx wrangler deploy --dry-run --outdir /tmp/cf` prints it |

Prerendered pages are read from Workers static assets (`staticAssetsIncrementalCache`) with cache interception on, so
a page request answers from the asset store without rendering (`x-opennext-cache: HIT`). Requests for `/_next/static`
files and `public/` files are served by the asset store without running the Worker at all, and they do not count
against the 100,000 requests a day of the free plan.

CPU per request, measured on the live Worker with `npx wrangler tail cusp-app --format json` (the `cpuTime` field),
December 2026:

| Request | CPU, warm isolate |
| --- | --- |
| App pages, block and provider pages, RSC navigation payloads | 2 to 15 ms, mostly under 6 |
| Home page (`/`, 484 KB of HTML) | 10 to 19 ms |
| `GET /api/gateway`, `POST /api/gateway/v1/chat/completions` | 6 to 14 ms |

The first request a fresh isolate sends to a gateway route takes 75 to 120 ms of CPU, because it loads the route's
code. Every request in the measurement completed (`outcome: ok`). The home page costs the most because the Worker
reads the page from a JSON cache entry; it was 637 KB before the frame and card icons moved to a shared SVG sprite
(`IconSprite` in `components/ui/Icons.tsx`).

Security headers come from three places. `next.config.ts` sets the fixed ones on every page. `public/_headers` sets
them on files the asset store serves itself. `site-worker.mjs`, the Worker's entry, wraps OpenNext's and adds a
Content-Security-Policy with a fresh nonce per page (`lib/security/csp.ts`), so only the site's own scripts run. A new
third-party script, frame or image host has to be added there first. `next dev` and `next start` send no policy: check
with `npm run preview:cf`.

Commands:

```sh
npx wrangler login    # once per machine
npm run preview:cf    # build, then serve the Worker locally on http://localhost:8787
npm run deploy:cf     # scripts/deploy-site.sh: builds with the live gateway and site URLs, checks the size, deploys, checks pages
```

`opennextjs-cloudflare preview` and `deploy` copy the prerendered pages into the asset store before starting.
Plain `wrangler dev` skips that step and renders every page instead, so use the npm scripts.

## Environment variables

None are needed: with nothing set the app builds in local mode. `scripts/deploy-site.sh` sets
`NEXT_PUBLIC_CUSP_API_URL=https://api.cusp.fi` (the live devnet gateway, read through `apiBase` in
`lib/site.ts`); without it docs and samples point at a local `npm --prefix api run dev:stack` on port 8787. The other
names below are optional.

Build time (read by `next build`, so set them in the shell or CI that runs `scripts/deploy-site.sh`, or on the Vercel
project): `NEXT_PUBLIC_CUSP_MODE`, `NEXT_PUBLIC_SOLANA_RPC_URL`, `NEXT_PUBLIC_CUSP_GATEWAY_URL`,
`NEXT_PUBLIC_CUSP_FAUCET_URL`, `NEXT_PUBLIC_CUSP_PROGRAM_ID`, `NEXT_PUBLIC_CUSP_COMMIT_SECS`,
`NEXT_PUBLIC_CUSP_REVEAL_SECS`. The README's chain mode section describes them.

Run time (Worker secrets via `npx wrangler secret put <NAME>`, or Vercel project variables):

| Name | Effect |
| --- | --- |
| `CUSP_GATEWAY_SECRET` | 64 hex characters: pins the gateway's receipt-signing key. Without it each server instance makes its own key. |
| `CUSP_GATEWAY_UPSTREAM_URL` | OpenAI-compatible base URL to forward chat completions to. Without it the gateway simulates replies. |
| `CUSP_GATEWAY_UPSTREAM_KEY` | Bearer key for the upstream. |
| `CUSP_GATEWAY_UPSTREAM_MODEL` | Model name to send upstream in place of the requested one. |

## The gateway (`cusp-api`)

| | |
| --- | --- |
| Worker | `cusp-api`, config in `api/wrangler.jsonc` |
| URL | https://api.cusp.fi, a Workers custom domain (OpenAI base `/v1`, playground `/playground`, status `/v1/status`); `cusp-api.08quant.workers.dev` keeps answering |
| Durable Objects (SQLite) | `PROVIDERS` → `ProviderConnection` (one per node key), `LEDGER` → `AccountLedger` (one per payer), `PROVIDER_LEDGER` → `ProviderLedger` (one per provider) |
| D1 | `cusp-api`: directory and request log, schema in `api/migrations/` |
| Other bindings | `AI` (Workers AI house node), `RATE_LIMITER` (120 requests a minute per key), cron every 5 minutes |
| Plan | Free. The Worker only authenticates, routes and holds; streaming, receipt checks and billing run in the Durable Objects, so the 10 ms CPU limit applies to the thin part |

Secrets, set with `npx wrangler secret put <NAME>` or `npx wrangler secret bulk <file.json>` from `api/` (never
committed; keep the key files outside the repo):

| Name | What |
| --- | --- |
| `GATEWAY_KEY` | 64 hex: ed25519 seed that countersigns receipts |
| `SESSION_SECRET` | 64 hex: HMAC key for sign-in challenges and session tokens |
| `PRIVY_APP_SECRET` | Email sign-in: the Privy app's secret, used to read a user's wallet. Email sign-in answers 503 without it. The app ID is the public `PRIVY_APP_ID` var in `api/wrangler.jsonc` and must match `lib/cusp/privy.ts` |
| `ADMIN_TOKEN` | Bearer token for `/v1/admin/*` (test credit top-ups, house publish) |
| `HOUSE_PROVIDERS` | JSON array of house providers (name, operator, status, signers, offers); a `builtin: "workers-ai"` entry is the built-in node |
| `HOUSE_AI_KEY` | 64 hex: seed the Workers AI house node signs receipts with; its public key must be in that entry's `signers` |
| `OPERATOR_KEY` | 64 hex: signs operator-mode leg-1 vouchers (payments, lane M) |
| `ROUTER_KEY` | 64 hex: signs leg-2 vouchers to providers (payments, lane M) |
| `PROVIDER_FAUCET_KEY` | 64 hex: a devnet key holding SOL and CUSP USDC, used only for new providers' one-click funds (`/v1/providers/:provider/fund`). Off without it; `/v1/status` says when it runs low |
| `SOLANA_RPC_URL` | Keyed Solana devnet RPC URL (the public devnet RPC answers 403 to Cloudflare Workers); the pay-per-request door, session admission, settlement and hourly anchors need it |

First deploy, from `api/`:

```sh
npx wrangler d1 create cusp-api                     # put the id in wrangler.jsonc
npx wrangler d1 migrations apply cusp-api --remote
npx wrangler deploy
npx wrangler secret bulk secrets.json               # the table above; delete the file afterwards
curl -X POST https://api.cusp.fi/v1/admin/house/publish -H "authorization: Bearer $ADMIN_TOKEN"
npx tsx scripts/smoke.ts https://api.cusp.fi
```

After that a release is `npm run deploy` in `api/`, then the smoke script. `npm run deploy` applies new D1 migrations
before the code that reads them; if you call `wrangler deploy` yourself, run `migrations apply` first. `npx wrangler rollback` returns to the
previous version; `npx wrangler tail cusp-api` streams logs.

The smoke script and the live tests mark their requests `x-cusp-traffic: internal`, so a release never moves the speed
figures the site shows. A wallet used for checks, demos or recordings is flagged once, with the requests it already made:

```sh
curl -X POST https://api.cusp.fi/v1/admin/internal-accounts -H "authorization: Bearer $ADMIN_TOKEN" \
  -H "content-type: application/json" -d '{"accounts":["<wallet>"],"note":"live checks"}'
```

Supply on the live gateway today is the CUSP-operated Workers AI node `cusp-cloud` (Gemma 4 26B A4B and gpt-oss-20b,
spec section 12). Its receipts say `servedVia: "upstream"`, `upstream: "cloudflare-workers-ai"`, and its tier is
`signed`: CUSP claims the model, and Cloudflare does not attest which build of the weights it runs. It is allowed
only while payments are in test tokens. Outside nodes dial in to `wss://api.cusp.fi/v1/node/connect`
(spec section 5) and need no open port.

## Vercel (frozen)

| | |
| --- | --- |
| Vercel project | `cusp-app` (team `adityaakrs-projects`) |
| URL | https://cusp-app-eight.vercel.app, serving its last deployment |
| Git deploys | off: `vercel.json` sets `git.deploymentEnabled` to `false`, so pushes to GitHub build nothing on Vercel |

Vercel is no longer a release target: do not deploy to it or change the project. Its last deployment stays up so
links to it keep working. The Hobby plan pauses the project when it goes over its usage limits and serves again once
they reset. `npm run build` still builds the app the way Vercel would (Next.js preset, repository root, Node.js 22.x,
no environment variables).

This project is separate from the older `cusp` and `cusp-96d5` Vercel projects, which serve the previous Vite site
on cusp.fi.
