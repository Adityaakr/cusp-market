import { PRIVY_APP_ID_COMMITTED, PRIVY_CSP } from "../cusp/privy";

/**
 * The site's Content-Security-Policy. The app keeps keys and sessions in the browser, so a script that is not ours must
 * not run there: scripts come from this origin or carry this response's nonce, and `'unsafe-inline'` is not allowed.
 *
 * Every page is prerendered, so the nonce cannot be written at build time and Next's own nonces would make every page
 * render per request. `site-worker.mjs` adds it on the way out instead. That is sound because the HTML it stamps is
 * the build's own output: no page puts anything from a visitor or from the gateway into its HTML on the server.
 *
 * `connect-src` allows any https address because Settings lets a person point the app at another gateway, and
 * localhost for one that runs on their machine.
 */
export function siteCsp(nonce: string, privy: boolean = PRIVY_APP_ID_COMMITTED !== ""): string {
  // Privy sign-in (lib/cusp/privy.ts), once its app ID is set: its wallet and captcha frames, its captcha script and
  // account pictures. Without the ID the policy is unchanged.
  const add = (list: readonly string[]) => (privy ? ` ${list.join(" ")}` : "");
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'${add(PRIVY_CSP.script)}`,
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'", // style attributes: React and motion set them on nearly every page
    `img-src 'self' data: blob:${add(PRIVY_CSP.img)}`,
    "font-src 'self'",
    "connect-src 'self' https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*",
    "object-src 'none'",
    privy ? `frame-src ${PRIVY_CSP.frame.join(" ")}` : "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function newNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}

/**
 * The headers of an HTML answer that carries `nonce`. The page and its policy only work as a pair, so a browser must
 * never keep one and refresh the other: no validators, no shared caching.
 */
export function pageHeaders(from: Headers, nonce: string): Headers {
  const h = new Headers(from);
  h.set("content-security-policy", siteCsp(nonce));
  h.set("cache-control", "private, no-cache");
  h.delete("etag");
  h.delete("last-modified");
  h.delete("content-length");
  return h;
}
