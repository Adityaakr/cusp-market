// OpenNext for Cloudflare: builds the app into a Worker (.open-next/worker.js) plus static assets.
// Prerendered pages are served from Workers static assets (read-only cache). The app uses no ISR or
// revalidation, so it needs no R2 bucket, KV namespace or Durable Object, and stays on the free plan.
import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
  enableCacheInterception: true,
});
