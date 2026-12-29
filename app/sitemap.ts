import type { MetadataRoute } from "next";
import { docs } from "@/content/docs";
import { siteUrl } from "@/lib/site";

/** Public pages of the site and docs. The /app product is left out: it is a signed-in tool, not content. */
export default function sitemap(): MetadataRoute.Sitemap {
  const pages = ["", "/providers", "/providers/models", "/agents", "/agents/buy", "/agents/node", "/verification", "/docs", ...docs.map((d) => `/docs/${d.slug}`), "/stats", "/status", "/privacy-policy", "/terms-of-service"];
  return pages.map((p) => ({ url: `${siteUrl}${p}` }));
}
