#!/usr/bin/env node
// Runs the bundled CLI when built (`npm run build`), otherwise the TypeScript source through tsx.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bundled = join(root, "dist", "cusp-node.mjs");
let mod;
if (existsSync(bundled)) {
  mod = await import(pathToFileURL(bundled).href);
} else {
  const { register } = await import("tsx/esm/api");
  register();
  mod = await import(pathToFileURL(join(root, "src", "cli.ts")).href);
}
process.exit(await mod.run(process.argv.slice(2)));
