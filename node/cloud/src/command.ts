/**
 * `cusp-node cloud`: rent a GPU, start a CUSP node on it, see it, and stop it.
 *
 * Each launch gets its own receipt key, made here and kept in ~/.cusp/cloud/<name>/, so the node keeps its identity if
 * the machine is lost. The provider wallet's private key never leaves this computer: only its public key is sent.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { parseArgs, type Args } from "../../src/args";
import { secureApi } from "../../src/config";
import { generateKey, loadOrCreateKey, writeKeyFile } from "../../src/keys";
import { CATALOG, findModel } from "../../install/src/models";
import { CLOUD_MODELS } from "./sizing";
import { cuspHome, gatewayFromEnv, readIdentity } from "../../install/src/nodecli";
import { terminalUi, type Ui } from "../../install/src/ui";
import { findGpu, GPUS, listPrice, LIST_PRICES, PRICES_AS_OF, PROVIDERS, type Gpu, type ProviderId } from "./gpus";
import { CloudError, redact, type CloudProvider, type Ctx } from "./provider";
import { CLOUDS } from "./providers";
import { buildSpec, GPU_IMAGE, type LaunchSpec } from "./spec";
import { DEFAULT_CONTEXT, sizeFor } from "./sizing";

export const CLOUD_HELP = `cusp-node cloud: run a CUSP provider node on a rented GPU

  cloud gpus [--model M] [--provider P]     which GPUs fit each model, how many chats, and what they cost
  cloud up --provider P --gpu G [options]   rent a GPU and start a node on it (asks before it spends)
  cloud list                                your cloud nodes and their state at the provider
  cloud down <name>                         stop one and stop paying for it
  cloud keys --count N --out DIR            make receipt keys for the Terraform modules or the Helm chart

  --provider P     ${PROVIDERS.join(" | ")}
  --gpu G          ${GPUS.map((g) => g.id).join(" | ")}

up options
  --model M        catalogue model (default: the largest launch model that fits)
  --wallet PUBKEY  your provider wallet's public key (default: this computer's node)
  --image REF      your own build of the GPU image (or $CUSP_GPU_IMAGE; default ${GPU_IMAGE})
  --name NAME      default cusp-<model>-<gpu>
  --count N        start N nodes, one GPU and one receipt key each
  --gpus N         split one model over 2, 4 or 8 GPUs (Runpod and Modal), only for a model that needs it
  --context N      longest chat in tokens (default ${DEFAULT_CONTEXT}, less if the GPU is small)
  --max-price USD  refuse anything dearer per hour, per node
  --region R       Lambda region, AWS region or Google Cloud zone
  --instance-type T, --ssh-key NAME (Lambda), --community (Runpod), --hours N (io.net)
  --dry-run        print exactly what would be sent, contact nobody
  --yes            do not ask (needs --max-price)

Credentials come from the environment or the provider's own tool, and are never written to disk:
${Object.values(CLOUDS).map((p) => `  ${p.id.padEnd(8)} ${(p.auth.env ?? `the ${p.auth.tool} command`).padEnd(20)} ${p.auth.how}`).join("\n")}
`;

export interface CloudRecord {
  v: 1;
  name: string;
  provider: ProviderId;
  /** The provider's id; null when a launch was sent and its answer never arrived. */
  id: string | null;
  state: "launching" | "up" | "down";
  model: string;
  gpu: string;
  gpus: number;
  region?: string;
  usdPerHour: number | null;
  signer: string;
  wallet: string;
  createdAt: string;
  endedAt?: string;
}

export interface Deps {
  ctx: Ctx;
  ui: Ui;
  /** ~/.cusp/cloud */
  dir: string;
  /** Provider wallet of this computer's own node, if it has one. */
  localWallet: () => string | null;
  now: () => Date;
}

function realDeps(yes: boolean): Deps {
  const ui = terminalUi({ yes });
  return {
    ui,
    dir: process.env.CUSP_CLOUD_HOME || join(homedir(), ".cusp", "cloud"),
    localWallet: () => readIdentity(cuspHome()).provider ?? null,
    now: () => new Date(),
    ctx: {
      fetch,
      env: process.env,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      log: (s) => ui.say(`  ${s}`),
      withFile: async (name, content, f) => {
        const dir = mkdtempSync(join(tmpdir(), "cusp-cloud-"));
        try {
          writeFileSync(join(dir, name), content, { mode: 0o600 });
          return await f(join(dir, name));
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
      exec: (cmd, args, env) =>
        new Promise((resolve) => {
          const c = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
          let stdout = "";
          let stderr = "";
          c.stdout.on("data", (d) => (stdout += d));
          c.stderr.on("data", (d) => (stderr += d));
          c.on("error", (e: NodeJS.ErrnoException) => resolve({ code: e.code === "ENOENT" ? 127 : 1, stdout, stderr: stderr || e.message }));
          c.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
        }),
    },
  };
}

const recordPath = (d: Deps, name: string) => join(d.dir, name, "cloud.json");

export function readRecord(d: Deps, name: string): CloudRecord | null {
  if (!/^[a-z][a-z0-9-]{1,43}$/.test(name) || !existsSync(recordPath(d, name))) return null;
  return JSON.parse(readFileSync(recordPath(d, name), "utf8")) as CloudRecord;
}

function writeRecord(d: Deps, r: CloudRecord): void {
  mkdirSync(join(d.dir, r.name), { recursive: true, mode: 0o700 });
  const p = recordPath(d, r.name);
  writeFileSync(`${p}.tmp`, JSON.stringify(r, null, 2) + "\n", { mode: 0o600 });
  renameSync(`${p}.tmp`, p);
}

const records = (d: Deps): CloudRecord[] => (existsSync(d.dir) ? readdirSync(d.dir).flatMap((n) => readRecord(d, n) ?? []) : []);

function providerArg(args: Args): CloudProvider {
  const p = args.get("provider");
  if (!p || !(PROVIDERS as readonly string[]).includes(p)) throw new Error(`--provider must be one of ${PROVIDERS.join(", ")}`);
  return CLOUDS[p as ProviderId];
}

function pickModel(gpu: Gpu, gpus: number, wanted: string | undefined): string {
  if (wanted) {
    const m = findModel(wanted);
    if (!m) throw new Error(`${wanted} is not in the catalogue: ${CATALOG.map((x) => x.id).join(", ")}`);
    if (!CLOUD_MODELS().includes(m)) throw new Error(`${m.id} cannot be sized for a rented GPU yet; these can: ${CLOUD_MODELS().map((x) => x.id).join(", ")}`);
    return m.id;
  }
  const fits = CLOUD_MODELS().filter((m) => sizeFor(m.id, gpu, gpus).fits).sort((a, b) => sizeFor(b.id, gpu, gpus).weightsGiB - sizeFor(a.id, gpu, gpus).weightsGiB);
  const pick = fits.find((m) => m.launch) ?? fits[0];
  if (!pick) throw new Error(`no catalogue model fits ${gpu.label}`);
  return pick.id;
}

const money = (x: number) => `$${x.toFixed(2)}`;

async function up(d: Deps, args: Args): Promise<number> {
  const { ui, ctx } = d;
  const p = providerArg(args);
  const dry = args.has("dry-run");
  const gpu = findGpu(args.get("gpu") ?? "");
  if (!gpu) throw new Error(`--gpu must be one of ${GPUS.map((g) => g.id).join(", ")}`);
  const gpus = args.num("gpus") ?? 1;
  if (gpus > 1 && !p.multiGpu) throw new Error(`${p.label}: one node over several GPUs is not supported here; use --count for more nodes, or the Terraform module or Helm chart in node/cloud`);
  const count = args.num("count") ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error("--count must be between 1 and 20");
  const maxPrice = args.num("max-price");
  if (maxPrice !== undefined && !(maxPrice > 0)) throw new Error("--max-price must be a price in USD per hour");
  const hours = args.num("hours");
  if (hours !== undefined && (!Number.isInteger(hours) || hours < 1 || hours > 8760)) throw new Error("--hours must be a whole number of hours, 1 to 8760");
  const context = args.num("context");
  if (context !== undefined && (!Number.isInteger(context) || context < 1024)) throw new Error("--context must be at least 1024 tokens");
  if (args.has("yes") && !dry && maxPrice === undefined) throw new Error("--yes spends money without asking, so it needs a limit: add --max-price USD (per hour, per node)");

  const model = pickModel(gpu, gpus, args.get("model"));
  const sizing = sizeFor(model, gpu, gpus, context ?? DEFAULT_CONTEXT);
  if (gpus > 1 && sizeFor(model, gpu, 1, context ?? DEFAULT_CONTEXT).fits) ui.warn(`${model} fits on one ${gpu.label}. ${gpus} separate nodes (--count ${gpus}) usually serve more requests than one split node.`);
  const wallet = args.get("wallet") ?? d.localWallet() ?? (dry ? "YOUR_PROVIDER_WALLET_PUBLIC_KEY" : undefined);
  if (!wallet) throw new Error("--wallet: your provider wallet's public key (or run `cusp-node init` here first)");
  if (!dry && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) throw new Error("--wallet must be a public key, not a key file");
  const image = args.get("image") ?? ctx.env.CUSP_GPU_IMAGE ?? GPU_IMAGE;

  const base = args.get("name") ?? `cusp-${model.split("/")[1]!.replace(/[^a-z0-9]+/g, "-")}-${gpu.id}`.slice(0, 38).replace(/-+$/, "");
  const names = count === 1 ? [base] : Array.from({ length: count }, (_, i) => `${base}-${i + 1}`);
  const gateway = args.get("api") ?? gatewayFromEnv(ctx.env as NodeJS.ProcessEnv);
  const specFor = (name: string, receiptKey: string): LaunchSpec => ({
    ...buildSpec({ name, image, provider: wallet, receiptKey, api: gateway === undefined ? undefined : secureApi(gateway), hfToken: ctx.env.HF_TOKEN, sizing }),
    region: args.get("region"),
    instanceType: args.get("instance-type"),
    sshKey: args.get("ssh-key"),
    community: args.has("community"),
    hours,
    maxPrice,
  });

  ui.step(`${count > 1 ? `${count} nodes, each ` : ""}${model} on ${gpus > 1 ? `${gpus} x ` : ""}${gpu.label}, ${p.label}`);
  ui.say(`  ${sizing.why}`);
  if (!sizing.fits) throw new Error("pick a GPU with more memory; `cusp-node cloud gpus` lists them");

  if (dry) {
    const plan = p.plan(specFor(names[0]!, "[receipt-key-made-at-launch]"));
    const list = listPrice(p.id, gpu.id);
    ui.say(`  ${list ? `list price about ${money(list * gpus)} an hour (${PRICES_AS_OF}, ${LIST_PRICES[p.id]!.source})` : "no list price on file; see the provider"}`);
    ui.say(`\n# ${plan.what}${plan.file ? `\n# ${plan.file}` : ""}\n${plan.body}`);
    ui.say("\ndry run: nothing was sent.");
    return 0;
  }

  for (const n of names) {
    const old = readRecord(d, n);
    if (old && old.state !== "down") throw new Error(`${n} already exists (${old.state}); stop it with \`cusp-node cloud down ${n}\` or pass another --name`);
  }

  const quote = await p.quote(ctx, specFor(names[0]!, "[receipt-key-made-at-launch]"));
  const list = listPrice(p.id, gpu.id);
  const guess = quote.usdPerHour ?? (list ? list * gpus : null);
  ui.say(`  ${guess === null ? "price: not given by the provider's API" : `${quote.usdPerHour === null ? "about " : ""}${money(guess)} an hour${count > 1 ? ` each, ${money(guess * count)} in total` : ""}, ${money(guess * count * 730)} if left on for a month`}`);
  ui.say(`  ${quote.detail}`);
  if (maxPrice !== undefined) {
    if (quote.usdPerHour === null && args.has("yes")) throw new Error(`${p.label} gives no price to check against --max-price, so --yes is refused; run it without --yes`);
    if (guess !== null && guess > maxPrice) throw new Error(`${money(guess)} an hour is above --max-price ${money(maxPrice)}`);
  }
  ui.warn(`This spends real money at ${p.label}. The coins the node earns have no money value.`);
  if (!args.has("yes")) {
    if (!ui.interactive) throw new Error("not a terminal, so nobody can confirm: add --yes and --max-price USD");
    if (!(await ui.confirm(`Start ${count === 1 ? names[0] : `${count} nodes`}?`, false))) {
      ui.say("  nothing was started.");
      return 1;
    }
  }

  let started = 0;
  for (const name of names) {
    const key = generateKey();
    const secret = JSON.stringify(Array.from(key.secretKey));
    const spec = specFor(name, secret);
    const old = readRecord(d, name);
    // Keep the receipt key of an earlier node of this name: it can still fetch that node's vouchers.
    if (old) renameSync(join(d.dir, name), join(d.dir, `.${name}-${Date.parse(old.createdAt)}`));
    writeKeyFile(join(d.dir, name, "receipt-key.json"), key);
    const rec: CloudRecord = { v: 1, name, provider: p.id, id: null, state: "launching", model, gpu: gpu.id, gpus, region: (quote.pick?.region as string | undefined) ?? spec.region, usdPerHour: guess, signer: key.publicKey, wallet, createdAt: d.now().toISOString() };
    // Written before the request, so a crash or a lost answer never leaves a paid machine without a trace.
    writeRecord(d, rec);
    try {
      // A marketplace offer can be rented once, so every further node asks again.
      const q = started === 0 ? quote : await p.quote(ctx, spec);
      if (started > 0 && maxPrice !== undefined && (q.usdPerHour ?? 0) > maxPrice) throw new Error(`the next offer is ${money(q.usdPerHour!)} an hour, above --max-price`);
      if (started > 0 && maxPrice === undefined && q.usdPerHour !== null && guess !== null && q.usdPerHour > guess * 1.2) throw new Error(`the next offer is ${money(q.usdPerHour)} an hour, over 20% above what you confirmed`);
      const r = await p.up(ctx, spec, q);
      writeRecord(d, { ...rec, id: r.id, state: "up", usdPerHour: r.usdPerHour ?? q.usdPerHour ?? guess, region: (q.pick?.region as string | undefined) ?? rec.region });
      started++;
      ui.ok(`${name}: started at ${p.label} as ${r.id}${r.detail ? ` (${r.detail})` : ""}${r.usdPerHour ? `, ${money(r.usdPerHour)} an hour` : ""}`);
      ui.say(`    receipt key ${key.publicKey}`);
    } catch (e) {
      const unsure = e instanceof CloudError && e.ambiguous;
      if (!unsure) writeRecord(d, { ...rec, state: "down", endedAt: d.now().toISOString() });
      ui.warn(`${name}: ${redact((e as Error).message, [secret, ctx.env.HF_TOKEN])}`);
      if (unsure) ui.warn(`The request may have gone through. Look for "${name}" in the ${p.label} console before you try again, or you may pay twice.`);
      if (started) ui.say(`  ${started} of ${count} started; the rest were not tried.`);
      return 1;
    }
  }
  ui.say("\n  The node connects within a minute or two and reports \"loading\" until the model is in memory. The first start");
  ui.say("  downloads the weights and can take 10 minutes or more.");
  ui.say("  Until these receipt keys are registered for your provider on Solana, the gateway sends them test prompts only.");
  ui.say("  See them: cusp-node cloud list     Stop paying: cusp-node cloud down <name>");
  return 0;
}

async function list(d: Deps, args: Args): Promise<number> {
  const rs = records(d).filter((r) => args.has("all") || r.state !== "down");
  const rows = await Promise.all(
    rs.map(async (r) => {
      let state: string = r.state;
      if (r.id && r.state !== "down") state = await CLOUDS[r.provider].status(d.ctx, r.id, r).then((s) => s.state, (e: Error) => `unknown (${e.message.slice(0, 120)})`);
      else if (r.state === "launching") state = "unconfirmed: check the provider's console";
      return { ...r, providerState: state };
    }),
  );
  if (args.has("json")) d.ui.say(JSON.stringify(rows, null, 2));
  else if (!rows.length) d.ui.say("no cloud nodes. Start one: cusp-node cloud up --provider runpod --gpu rtx4090");
  else {
    for (const r of rows) d.ui.say(`${r.name}  ${r.provider} ${r.id ?? "-"}  ${r.model} on ${r.gpus > 1 ? `${r.gpus} x ` : ""}${r.gpu}  ${r.usdPerHour ? `${money(r.usdPerHour)}/h` : "price unknown"}  ${r.providerState}`);
    const total = rows.reduce((s, r) => s + (r.state === "up" ? (r.usdPerHour ?? 0) : 0), 0);
    if (total) d.ui.say(`about ${money(total)} an hour in total, before storage and traffic`);
  }
  return 0;
}

async function down(d: Deps, name: string | undefined): Promise<number> {
  const r = name ? readRecord(d, name) : null;
  if (!r) throw new Error(name ? `no cloud node called ${name}; see \`cusp-node cloud list\`` : "usage: cusp-node cloud down <name>");
  if (r.state === "down") {
    d.ui.say(`${r.name} is already down.`);
    return 0;
  }
  const p = CLOUDS[r.provider];
  if (!r.id) throw new Error(`the launch of ${r.name} was never confirmed. Look for it in the ${p.label} console, delete it there if it exists, then remove ${join(d.dir, r.name)}`);
  await p.down(d.ctx, r.id, r);
  const s = await p.status(d.ctx, r.id, r).catch(() => null);
  if (s?.running) {
    d.ui.warn(`${p.label} accepted the request but still reports ${r.name} as ${s.state}. Run \`cusp-node cloud list\` in a minute to make sure it stopped.`);
    return 1;
  }
  writeRecord(d, { ...r, state: "down", endedAt: d.now().toISOString() });
  d.ui.ok(`${r.name} is stopped at ${p.label}${s ? ` (${s.state})` : ""}. Its receipt key stays in ${join(d.dir, r.name)}.`);
  return 0;
}

function gpus(d: Deps, args: Args): number {
  const only = args.get("model");
  const models = CLOUD_MODELS().filter((m) => !only || findModel(only)?.id === m.id);
  if (!models.length) throw new Error(`${only} is not in the catalogue`);
  const p = args.get("provider") ? providerArg(args).id : null;
  const rows = models.flatMap((m) =>
    GPUS.filter((g) => !p || g.names[p]).map((g) => {
      const s = sizeFor(m.id, g);
      const prices = PROVIDERS.flatMap((x) => (listPrice(x, g.id) !== null && (!p || x === p) ? [{ provider: x, usdPerHour: listPrice(x, g.id)! }] : [])).sort((a, b) => a.usdPerHour - b.usdPerHour);
      return { model: m.id, gpu: g.id, fits: s.fits, weightsGiB: s.weightsGiB, chatMemoryGiB: s.kvGiB, maxContext: s.maxModelLen, capacity: s.capacity, prices, offeredBy: PROVIDERS.filter((x) => g.names[x]) };
    }),
  );
  if (args.has("json")) {
    d.ui.say(JSON.stringify({ pricesAsOf: PRICES_AS_OF, rows }, null, 2));
    return 0;
  }
  for (const m of models) {
    const mine = rows.filter((r) => r.model === m.id && r.fits);
    d.ui.step(`${m.id} (${rows.find((r) => r.model === m.id)?.weightsGiB} GiB of weights)`);
    if (!mine.length) d.ui.say("  fits none of these on its own");
    for (const r of mine) d.ui.say(`  ${r.gpu.padEnd(11)} ${String(r.chatMemoryGiB).padStart(5)} GiB for chats, up to ${String(r.maxContext).padStart(6)} tokens each, ${String(r.capacity).padStart(2)} at once   ${r.prices.map((x) => `${x.provider} ${money(x.usdPerHour)}`).join(", ") || `price: ask ${r.offeredBy.join(", ")}`}`);
  }
  d.ui.say(`\nUSD per hour, list prices read ${PRICES_AS_OF}; \`cloud up\` shows the live price where the provider's API gives one.`);
  return 0;
}

/** One key file per node, `<prefix>-0.json` and up: the names a Kubernetes StatefulSet gives its pods. */
function keys(d: Deps, args: Args): number {
  const out = args.get("out");
  const count = args.num("count") ?? 1;
  const prefix = args.get("prefix") ?? "cusp-gpu-node";
  if (!out || out === "true") throw new Error("usage: cusp-node cloud keys --count N --out DIR [--prefix NAME]");
  if (!Number.isInteger(count) || count < 1 || count > 200) throw new Error("--count must be between 1 and 200");
  if (!/^[a-z][a-z0-9-]{0,50}$/.test(prefix)) throw new Error("--prefix: lower-case letters, digits and dashes");
  for (let i = 0; i < count; i++) {
    const { key, created } = loadOrCreateKey(join(out, `${prefix}-${i}.json`));
    d.ui.say(`${prefix}-${i}  ${key.publicKey}${created ? "" : "  (kept)"}`);
  }
  d.ui.say(`\nThe files in ${out} are secret: keep them out of git. Register these public keys as receipt keys of your provider.`);
  return 0;
}

export async function cloud(argv: string[], deps?: Deps): Promise<number> {
  const args = parseArgs(argv, ["yes", "dry-run", "json", "all", "community", "help"]);
  const cmd = args._[0];
  const d = deps ?? realDeps(args.has("yes"));
  try {
    if (args.has("help") || !cmd || cmd === "help") {
      d.ui.say(CLOUD_HELP);
      return 0;
    }
    switch (cmd) {
      case "up":
        return await up(d, args);
      case "list":
      case "status":
        return await list(d, args);
      case "down":
        return await down(d, args._[1]);
      case "keys":
        return keys(d, args);
      case "gpus":
        return gpus(d, args);
      default:
        throw new Error(`unknown command cloud ${cmd}; see cusp-node cloud help`);
    }
  } catch (e) {
    d.ui.warn((e as Error).message);
    return 1;
  } finally {
    d.ui.close();
  }
}
