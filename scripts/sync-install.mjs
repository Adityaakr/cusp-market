// Serve the node installer from the site: copy node/install/install.sh to public/install.sh (gitignored), so
// `curl -fsSL https://cusp-app.08quant.workers.dev/install.sh | sh` gets the script on main. Runs before dev and build.
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(join(root, "public"), { recursive: true });
copyFileSync(join(root, "node/install/install.sh"), join(root, "public/install.sh"));
