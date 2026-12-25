/**
 * Writes the files that repeat what the code knows: ready-made provider templates, and the setup script, catalogue and
 * sizes the Terraform modules and the Helm chart read. It also puts this version's GPU image into those modules, the
 * chart and the app's Docker command: run it after raising the node's version. A test fails when they are out of date.
 *
 *   npm run --prefix node/cloud generate
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CATALOG } from "../../install/src/models";
import { GPUS, PROVIDERS, type ProviderId } from "./gpus";
import { CLOUDS } from "./providers";
import { sizeFor } from "./sizing";
import { buildSpec, GPU_IMAGE } from "./spec";
import { userData } from "./userdata";

const WALLET = "YOUR_PROVIDER_WALLET_PUBLIC_KEY";

/** The setup script as a Terraform template. Terraform's own markers in the script are escaped by doubling them. */
export function setupTemplate(): string {
  const render = (autoUpdate: boolean) =>
    userData({ image: "@@IMAGE@@", env: { "@@ENV@@": "" }, secrets: {} }, { autoUpdate, dockerLogOptions: "@@LOG@@" })
      .split("${").join("$${")
      .split("%{").join("%%{")
      .split("@@ENV@@=").join("${env_file}")
      .split("@@IMAGE@@").join("${image}")
      .split("@@LOG@@").join("${docker_log_options}");
  const on = render(true);
  const off = render(false);
  let a = 0;
  while (on[a] === off[a]) a++;
  a = on.lastIndexOf("\n", a - 1) + 1;
  const tail = off.slice(a);
  if (!on.endsWith(tail)) throw new Error("the auto-update block is no longer one insertion");
  return `${on.slice(0, a)}%{ if auto_update ~}\n${on.slice(a, on.length - tail.length)}%{ endif ~}\n${tail}`;
}

export function catalogue(): unknown {
  const models = CATALOG.filter((m) => m.vllm);
  return {
    builds: Object.fromEntries(models.map((m) => [m.id, { repo: m.vllm!.repo, revision: m.vllm!.revision, tool_parser: m.vllm!.toolParser ?? "" }])),
    machines: Object.fromEntries(GPUS.map((g) => [g.id, { aws: g.names.aws ?? "", gcp: g.names.gcp ?? "" }])),
    sizes: Object.fromEntries(
      models.map((m) => [
        m.id,
        Object.fromEntries(
          GPUS.map((g) => [g.id, sizeFor(m.id, g)] as const)
            .filter(([, s]) => s.fits)
            .map(([id, s]) => [id, { max_model_len: s.maxModelLen, capacity: s.capacity }]),
        ),
      ]),
    ),
  };
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The README with its size table filled in. */
function readme(): string {
  const models = CATALOG.filter((m) => m.vllm);
  const rows = GPUS.map((g) => `| ${g.label} (\`${g.id}\`) | ${models.map((m) => { const s = sizeFor(m.id, g); return s.fits ? `${s.maxModelLen} / ${s.capacity}` : "-"; }).join(" | ")} |`);
  const table = [`| GPU | ${models.map((m) => m.id).join(" | ")} |`, `|---|${models.map(() => "---").join("|")}|`, ...rows].join("\n");
  return readFileSync(join(ROOT, "README.md"), "utf8").replace(/(<!-- generated: sizes -->\n)[\s\S]*?(<!-- \/generated -->)/, (_, a: string, b: string) => `${a}${table}\n${b}`);
}

/** Files that name the GPU image, and how each writes it. */
const IMAGE_IN: [string, RegExp, string][] = [
  ["terraform/aws/variables.tf", /ghcr\.io\/adityaakr\/cusp-node:[\w.]+-cuda/, GPU_IMAGE],
  ["terraform/gcp/variables.tf", /ghcr\.io\/adityaakr\/cusp-node:[\w.]+-cuda/, GPU_IMAGE],
  ["helm/cusp-gpu-node/values.yaml", /tag: [\w.]+-cuda/, `tag: ${GPU_IMAGE.split(":")[1]}`],
  ["../../components/app/provider/HardwarePicker.tsx", /ghcr\.io\/adityaakr\/cusp-node:[\w.]+-cuda/, GPU_IMAGE],
];

const GPU_FOR: Record<ProviderId, string> = { runpod: "rtx4090", vast: "rtx4090", lambda: "a10", modal: "l4", aws: "l4", gcp: "l4", akash: "rtx4090", ionet: "rtx4090" };

/** Path under node/cloud, and contents. */
export function generated(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of PROVIDERS) {
    if (id === "aws" || id === "gcp") continue; // the Terraform modules cover these two
    const gpu = GPUS.find((g) => g.id === GPU_FOR[id])!;
    const spec = buildSpec({ name: "cusp-node", image: GPU_IMAGE, provider: WALLET, receiptKey: "[receipt-key]", sizing: sizeFor("qwen/qwen3-8b", gpu) });
    const plan = CLOUDS[id].plan({ ...spec, ...(id === "ionet" ? { hours: 24 } : {}) });
    out[`templates/${plan.file!}`] = plan.body + (plan.body.endsWith("\n") ? "" : "\n");
  }
  const cat = JSON.stringify(catalogue(), null, 2) + "\n";
  for (const cloud of ["aws", "gcp"]) {
    out[`terraform/${cloud}/setup.sh.tftpl`] = setupTemplate();
    out[`terraform/${cloud}/catalogue.json`] = cat;
  }
  out["helm/cusp-gpu-node/catalogue.json"] = cat;
  out["README.md"] = readme();
  for (const [path, was, is] of IMAGE_IN) {
    const text = readFileSync(join(ROOT, path), "utf8");
    if (!was.test(text)) throw new Error(`${path} no longer names the GPU image`);
    out[path] = text.replace(was, is);
  }
  return out;
}

if (process.argv[1]?.endsWith("generate.ts")) {
  for (const [path, text] of Object.entries(generated())) {
    mkdirSync(dirname(join(ROOT, path)), { recursive: true });
    writeFileSync(join(ROOT, path), text);
    console.log(path);
  }
}
