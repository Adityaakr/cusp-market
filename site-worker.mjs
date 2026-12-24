// The site's Worker: OpenNext's, with a Content-Security-Policy on every page (lib/security/csp.ts says why here).
// The other security headers are in next.config.ts, and in public/_headers for files the asset store serves itself.
import openNext from "./.open-next/worker.js";
import { newNonce, pageHeaders } from "./lib/security/csp.ts";

export default {
  async fetch(request, env, ctx) {
    // A 304 would pair a stored page with a new nonce, so pages are always answered in full. Data requests keep theirs.
    if (!request.headers.has("rsc") && request.headers.has("if-none-match")) {
      request = new Request(request);
      request.headers.delete("if-none-match");
    }
    const res = await openNext.fetch(request, env, ctx);
    const type = res.headers.get("content-type") ?? "";
    if (type.startsWith("text/x-component")) {
      // Page data for client navigation and prefetch names the chunks of the build that made it. Next marks prerendered
      // data cacheable for a year, and a browser that keeps it asks for chunks a later deploy no longer has. Revalidate
      // every time instead (the etag keeps that a 304).
      const data = new Response(res.body, res);
      data.headers.set("cache-control", "private, no-cache");
      return data;
    }
    if (!type.startsWith("text/html")) return res;
    const nonce = newNonce();
    const page = new Response(res.body, { status: res.status, statusText: res.statusText, headers: pageHeaders(res.headers, nonce) });
    return new HTMLRewriter().on("script", { element: (e) => void e.setAttribute("nonce", nonce) }).transform(page);
  },
};
