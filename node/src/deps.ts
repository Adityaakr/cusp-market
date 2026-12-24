/**
 * Chain commands need the node's own @solana/web3.js (1.x, pinned in node/package.json). Run from a source checkout
 * where `npm ci --prefix node` was never run, the import falls through to whatever the repository root installed (the
 * site uses web3.js 3.x), whose objects the SDK's program client (web3.js 1.x) cannot use; the failure then surfaces
 * deep inside a transaction. This check names the fix instead. The bundled CLI carries its own copy and skips it.
 */
import { createRequire } from "node:module";

export function assertSolanaDeps(): void {
  const req = createRequire(import.meta.url);
  let path: string;
  try {
    path = req.resolve("@solana/web3.js/package.json");
  } catch {
    return; // bundled: web3.js is inside the bundle
  }
  const version = (req(path) as { version?: string }).version ?? "?";
  if (!version.startsWith("1.")) {
    throw new Error(`found @solana/web3.js ${version} at ${path}, but cusp-node needs its own 1.x copy: run \`npm ci --prefix node\` in the repository (from a source checkout), then retry`);
  }
}
