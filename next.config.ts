import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The CUSP SDK ships TypeScript source (sdk/src) and is linked as a local package.
  transpilePackages: ["@cusp/sdk"],
  turbopack: {
    resolveAlias: {
      fs: { browser: "./lib/shims/empty.js" },
    },
  },
  // Block and provider pages are one prerendered shell each (components/app/ShellRoute.tsx): every id is served
  // the static `_` page, so no request renders on the server. beforeFiles runs ahead of the dynamic routes.
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/app/blocks/:id((?!_$)[^/]+)", destination: "/app/blocks/_" },
        { source: "/app/providers/:id((?!_$)[^/]+)", destination: "/app/providers/_" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default nextConfig;
