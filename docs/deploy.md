# Deploying the site and app

The Next.js site and the app under `/app` build for two hosts from the same code: Vercel and Cloudflare Workers
(free plan). Both serve the same pages.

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
| URL | `https://cusp-app.<account subdomain>.workers.dev` |
| Adapter | `@opennextjs/cloudflare`, config in `open-next.config.ts` |
| Bindings | `ASSETS` only. No R2, KV, D1, Durable Objects or Images, so nothing needs a paid plan or a card |
| Worker size | about 1.9 MiB gzipped (free limit 3 MiB): `npx wrangler deploy --dry-run --outdir /tmp/cf` prints it |

Prerendered pages are read from Workers static assets (`staticAssetsIncrementalCache`) with cache interception on, so
a page request answers from the asset store without rendering (`x-opennext-cache: HIT`). Requests for `/_next/static`
files and `public/` files are served by the asset store without running the Worker at all, and they do not count
against the 100,000 requests a day of the free plan.

Commands:

```sh
npx wrangler login    # once per machine
npm run preview:cf    # build, then serve the Worker locally on http://localhost:8787
npm run deploy:cf     # build, then deploy to workers.dev
```

`opennextjs-cloudflare preview` and `deploy` copy the prerendered pages into the asset store before starting.
Plain `wrangler dev` skips that step and renders every page instead, so use the npm scripts.

## Environment variables

None are needed: with nothing set the app builds in local mode, which is what both hosts serve today. The names
below are optional.

Build time (read by `next build`, so set them in the shell or CI that runs `npm run deploy:cf`, or on the Vercel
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

## Vercel

| | |
| --- | --- |
| Vercel project | `cusp-app` (team `adityaakrs-projects`) |
| Production URL | https://cusp-app-eight.vercel.app (app at https://cusp-app-eight.vercel.app/app) |
| Git | GitHub `Adityaakr/cusp-market`, production branch `main` |
| Framework | Next.js preset, repository root, default build (`npm run build`), Node.js 22.x |
| Environment | none set, so the app builds in local mode (`NEXT_PUBLIC_CUSP_MODE` unset) |

Every push to `main` deploys to production. Pushes to other branches get preview deployments, which sit behind
Vercel login (Standard Protection). The production `.vercel.app` URL is public. The Hobby plan pauses the project when
it goes over its usage limits; it serves again once the limits reset.

This project is separate from the older `cusp` and `cusp-96d5` Vercel projects, which serve the previous Vite site
on cusp.fi. No custom domain is attached to `cusp-app`.

To run chain mode on Vercel instead, set `NEXT_PUBLIC_CUSP_MODE=chain` and the `NEXT_PUBLIC_*` values described in
the README's chain mode section on the project, then redeploy. Those are build-time values.
