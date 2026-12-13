# Deploying the site and app

The Next.js site and the app under `/app` are hosted on Vercel.

| | |
| --- | --- |
| Vercel project | `cusp-app` (team `adityaakrs-projects`) |
| Production URL | https://cusp-app-eight.vercel.app (app at https://cusp-app-eight.vercel.app/app) |
| Git | GitHub `Adityaakr/cusp-market`, production branch `main` |
| Framework | Next.js preset, repository root, default build (`npm run build`), Node.js 22.x |
| Environment | none set, so the app builds in local mode (`NEXT_PUBLIC_CUSP_MODE` unset) |

Every push to `main` deploys to production. Pushes to other branches get preview deployments, which sit behind
Vercel login (Standard Protection). The production `.vercel.app` URL is public.

This project is separate from the older `cusp` and `cusp-96d5` Vercel projects, which serve the previous Vite site
on cusp.fi. No custom domain is attached to `cusp-app`.

To run chain mode on Vercel instead, set `NEXT_PUBLIC_CUSP_MODE=chain` and the `NEXT_PUBLIC_*` values described in
the README's chain mode section on the project, then redeploy. Those are build-time values.
