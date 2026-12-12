import { writeFileSync } from "node:fs";

import { measure } from "./measure";

const out = process.argv[process.argv.indexOf("--out") + 1];
const r = await measure((s) => console.log(s));
const report = { runtime: `node ${process.version}`, ...r };
console.log(JSON.stringify(report, null, 2));
if (process.argv.includes("--out")) writeFileSync(out, JSON.stringify(report, null, 2));
