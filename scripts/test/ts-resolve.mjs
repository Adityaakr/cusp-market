/**
 * Lets `node --test` load the app's TypeScript modules as the bundler does: extensionless relative imports and
 * the `@/` alias resolve to `.ts` / `.tsx` files. Node strips the types itself. Used by `npm run test:cusp`.
 */
import { existsSync, statSync } from "node:fs";
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

if (!globalThis.__cuspTsResolve) {
  globalThis.__cuspTsResolve = true;
  register(import.meta.url, import.meta.url);
}

function candidate(base) {
  for (const ext of ["", ".ts", ".tsx", "/index.ts"]) {
    const p = base + ext;
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  return null;
}

export async function resolve(specifier, context, next) {
  let base = null;
  if (specifier.startsWith("@/")) base = root + specifier.slice(2);
  else if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:"))
    base = fileURLToPath(new URL(specifier, context.parentURL));
  if (base) {
    const hit = candidate(base);
    if (hit) return next(pathToFileURL(hit).href, context);
  }
  return next(specifier, context);
}
