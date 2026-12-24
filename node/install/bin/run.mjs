#!/usr/bin/env node
// Source launcher for `cusp-node` with the setup commands: runs src/entry.ts through tsx (installed in node/).
// install.sh's source method points ~/.cusp/bin/cusp-node here. Not named cusp-node.mjs on purpose: node/src/cli.ts
// starts itself when argv[1] ends with that name, and entry.ts calls it instead.
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const { register } = await import("tsx/esm/api");
register();
await import(pathToFileURL(join(here, "..", "src", "entry.ts")).href);
