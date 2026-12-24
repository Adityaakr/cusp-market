import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The app's sidebar footer sits bottom-left; keep the dev indicator out of its way.
  devIndicators: { position: "bottom-right" },
  reactStrictMode: true,
  // The CUSP SDK ships TypeScript source (sdk/src) and is linked as a local package.
  transpilePackages: ["@cusp/sdk"],
  turbopack: {
    resolveAlias: {
      fs: { browser: "./lib/shims/empty.js" },
    },
  },
  // Pages keyed by an id from the URL are one prerendered shell each (lib/cusp/route-id.ts): every id is served
  // the static `_` page, so no request renders on the server. beforeFiles runs ahead of the dynamic routes.
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/app/models/:author((?!_$)[^/]+)/:slug([^/]+)", destination: "/app/models/_/_" },
        { source: "/app/providers/:id((?!_$)[^/]+)", destination: "/app/providers/_" },
        { source: "/app/receipts/:id((?!_$)[^/]+)", destination: "/app/receipts/_" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default nextConfig;
