import type { NextConfig } from "next";
import { PRIVY_APP_ID_COMMITTED, PRIVY_CLIENT_ID_COMMITTED } from "./lib/cusp/privy";

/** Sent with every response. The Content-Security-Policy needs a nonce per response, so site-worker.mjs adds it. */
const SECURITY_HEADERS = [
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" }, // wallets open pop-ups
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The app's sidebar footer sits bottom-left; keep the dev indicator out of its way.
  devIndicators: { position: "bottom-right" },
  reactStrictMode: true,
  // The CUSP SDK ships TypeScript source (sdk/src) and is linked as a local package.
  transpilePackages: ["@cusp/sdk"],
  // Privy sign-in is dormant until its app ID is set (lib/cusp/privy.ts). Inlined at build, so with no ID the code
  // that loads Privy is dropped from the bundle entirely.
  env: {
    NEXT_PUBLIC_PRIVY_APP_ID: process.env.NEXT_PUBLIC_PRIVY_APP_ID || PRIVY_APP_ID_COMMITTED,
    NEXT_PUBLIC_PRIVY_CLIENT_ID: process.env.NEXT_PUBLIC_PRIVY_CLIENT_ID || PRIVY_CLIENT_ID_COMMITTED,
  },
  turbopack: {
    resolveAlias: {
      fs: { browser: "./lib/shims/empty.js" },
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  // Pages keyed by an id from the URL are one prerendered shell each (lib/cusp/route-id.ts): every id is served
  // the static `_` page, so no request renders on the server. beforeFiles runs ahead of the dynamic routes.
  // cusp.fi is the canonical host: the workers.dev hostname and www answer 301 for pages (static files such as
  // /install.sh are served before this runs, so old install commands keep working).
  async redirects() {
    return [
      { source: "/:path*", has: [{ type: "host", value: "cusp-app.08quant.workers.dev" }], destination: "https://cusp.fi/:path*", statusCode: 301 },
      { source: "/:path*", has: [{ type: "host", value: "www.cusp.fi" }], destination: "https://cusp.fi/:path*", statusCode: 301 },
      // The agents hub is /agents, its guides /agents/buy and /agents/node, the machine entry /agents.md, and the
      // same guides for agents /agents/developers.md and /agents/providers.md. It lived at /cusp-agents for a day; those links keep working.
      { source: "/cusp-agents", destination: "/agents", permanent: true },
      { source: "/cusp-agents.md", destination: "/agents.md", permanent: true },
      { source: "/cusp-agents/:file(developers|providers)\\.md", destination: "/agents/:file.md", permanent: true },
      { source: "/cusp-agents/developers", destination: "/agents/buy", permanent: true },
      { source: "/cusp-agents/providers", destination: "/agents/node", permanent: true },
      { source: "/agents/developers", destination: "/agents/buy", permanent: false },
      { source: "/agents/providers", destination: "/agents/node", permanent: false },
    ];
  },
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/app/models/:author((?!_$)[^/]+)/:slug([^/]+)", destination: "/app/models/_/_" },
        { source: "/app/providers/:id((?!_$)[^/]+)", destination: "/app/providers/_" },
        { source: "/app/agents/:id((?!_$)[^/]+)", destination: "/app/agents/_" },
        { source: "/app/receipts/:id((?!_$)[^/]+)", destination: "/app/receipts/_" },
        // Docs as markdown for agents (lib/cusp/doc-markdown.ts): /docs.md and /docs/<page>.md.
        { source: "/docs.md", destination: "/docs-md" },
        { source: "/docs/:slug([a-z0-9-]+)\\.md", destination: "/docs-md/:slug" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default nextConfig;
