/**
 * Runs the docs' code samples, exactly as printed, against the live API: every code block marked `live` in
 * content/docs.ts and content/developer-docs.ts. TypeScript samples are also type-checked. Costs a few hundred
 * micro-USDC. Never run in `test:cusp`; it needs the network and a key.
 *
 *   CUSP_API_KEY=cusp_sk_... npm run test:samples [-- <filter>]
 *
 * CUSP_SAMPLE_MODEL=qwen/qwen3-8b runs the samples that name a model as the docs' model picker rewrites them for it.
 * CUSP_PYTHON is a Python with the openai package (default python3). CUSP_WALLET, a keypair file holding CUSP USDC,
 * also runs the pay-per-request sample. CUSP_CHANNEL and CUSP_SESSION_KEY also run the session sample.
 */
import { execFile } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chooseModel } from "@/components/developers/model-choice";
import { forModel, takesModel } from "@/components/developers/model-samples";
import { docs } from "@/content/docs";
import type { ApiModel } from "@/lib/cusp/api-types";
import { apiBase } from "@/lib/site";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SDK = join(ROOT, "sdk");
// Inside sdk/, so `openai` and `@cusp/sdk/*` resolve as they do for a reader who followed the SDK page.
const DIR = join(SDK, ".samples-live");
const filter = process.argv[2] ?? "";

if (!process.env.CUSP_API_KEY) throw new Error("set CUSP_API_KEY");
const has = { x402: !!process.env.CUSP_WALLET, session: !!process.env.CUSP_CHANNEL && !!process.env.CUSP_SESSION_KEY };

const picked = process.env.CUSP_SAMPLE_MODEL || null;
const choice = picked ? chooseModel(((await (await fetch(`${apiBase}/v1/models`)).json()) as { data: ApiModel[] }).data, picked) : null;
if (choice && choice.id !== picked) throw new Error(`${picked} is not live now`);

const all = docs.flatMap((d) =>
  d.blocks.flatMap((b, i) => ("code" in b && b.live ? [{ name: `${d.slug}-${i}-${(b.title ?? b.lang).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, lang: b.lang, code: b.code, live: b.live }] : [])),
);

const samples = choice ? all.filter(takesModel).map((s) => ({ ...s, code: forModel(s.code, choice.id, choice.thinking) })) : all;

type Ran = { status: number; stdout: string; stderr: string };
const run = (cmd: string, args: string[]): Promise<Ran> =>
  new Promise((done) => {
    execFile(cmd, args, { cwd: SDK, encoding: "utf8", timeout: 60_000, maxBuffer: 16 << 20 }, (e, stdout, stderr) => done({ status: e ? 1 : 0, stdout, stderr: e?.killed ? `${stderr}\ntimed out` : stderr }));
  });

/** What each language's output must not contain: an API error body still exits 0 under curl. */
const FAILED = /"error":\{|"error": \{|FAIL|Traceback|\bfalse\b\s*$/m;

rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR);
let failed = 0;
try {
  for (const s of samples.filter((x) => x.lang === "ts")) writeFileSync(join(DIR, `${s.name}.ts`), s.code + "\n");
  writeFileSync(join(DIR, "tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json", compilerOptions: { noEmit: true, rootDir: ".." }, include: ["*.ts"] }));
  const check = async () => {
    const tsc = await run("npx", ["tsc", "-p", DIR]);
    if (tsc.status !== 0) failed++;
    console.log(tsc.status === 0 ? "ok    type check" : `FAIL  type check\n${tsc.stdout}`);
  };
  const one = async (s: (typeof samples)[number]) => {
    if (s.live === "manual") return console.log(`types ${s.name} (type-checked only)`);
    if (s.live !== true && !has[s.live]) return console.log(`skip  ${s.name} (needs ${s.live})`);
    const started = Date.now();
    const r = await (s.lang === "ts" ? run("npx", ["tsx", join(DIR, `${s.name}.ts`)]) : s.lang === "py" ? run(process.env.CUSP_PYTHON ?? "python3", ["-c", s.code]) : run("bash", ["-c", s.code]));
    const out = r.stdout.trim();
    // The no-key sample is meant to answer 402 with a price.
    const priced = out.includes('"x402Version"') && out.includes('"accepts"');
    const ok = r.status === 0 && out !== "" && (priced || !FAILED.test(out));
    if (!ok) failed++;
    console.log(`${ok ? "ok   " : "FAIL "} ${s.name} ${Date.now() - started} ms\n      ${(ok ? out : `${out}\n${r.stderr}`).replace(/\s+/g, " ").slice(0, ok ? 170 : 1200)}`);
  };
  // They mostly wait on the network, so a few run at once; well under the key's 120 requests a minute.
  const queue = samples.filter((s) => s.name.includes(filter));
  const worker = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) await one(s);
  };
  await Promise.all([check(), ...Array.from({ length: 4 }, worker)]);
} finally {
  rmSync(DIR, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "all samples ran");
process.exit(failed ? 1 : 0);
