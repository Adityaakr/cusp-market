/**
 * Model registry CLI. Reads the Hugging Face Hub (read only, no weights downloaded).
 *
 *   tsx src/registry/cli.ts manifest <repo>[@revision] [--gguf FILE] [--provenance] [--out FILE]
 *   tsx src/registry/cli.ts catalogue [--in registry/launch-models.json] [--out registry/launch-catalogue.json]
 *
 * HF_TOKEN, if set, is sent for gated repos; nothing else leaves the machine.
 */
import { readFileSync, writeFileSync } from "node:fs";

import { flags } from "../shared/http";
import { buildManifest, earliestCommitWithWeights, HubClient } from "./hub";
import type { ModelManifest } from "./manifest";

interface LaunchModel {
  slug: string;
  repo: string;
  revision?: string;
  gguf?: string;
  note?: string;
}

function hub(): HubClient {
  return new HubClient(fetch, "https://huggingface.co", process.env.HF_TOKEN || undefined);
}

function summary(m: ModelManifest): string {
  const gb = (m.totals.weightBytes / 1e9).toFixed(1);
  return `${m.repo}@${m.commit.slice(0, 12)}  ${m.quantization.class} (${m.quantization.raw})  ${m.totals.shards} shards ${gb} GB  licence ${m.licence.id} [${m.licence.class}]  weightsRoot ${m.weightsRoot.slice(0, 16)}…`;
}

async function main(): Promise<void> {
  const [cmd, target] = process.argv.slice(2);
  const f = flags(process.argv.slice(target && !target.startsWith("--") ? 4 : 3));
  if (cmd === "manifest" && target) {
    const [repo, revision = "main"] = target.split("@");
    const m = await buildManifest(hub(), repo, revision, { ggufFile: f.gguf });
    const out: Record<string, unknown> = { ...m };
    if (f.provenance !== undefined) out.provenance = await earliestCommitWithWeights(hub(), m, revision);
    const text = JSON.stringify(out, null, 2) + "\n";
    if (f.out) writeFileSync(f.out, text);
    else process.stdout.write(text);
    console.error(summary(m));
    return;
  }
  if (cmd === "catalogue") {
    const list = JSON.parse(readFileSync(f.in ?? "registry/launch-models.json", "utf8")) as { models: LaunchModel[] };
    const h = hub();
    const entries: Record<string, unknown>[] = [];
    for (const lm of list.models) {
      try {
        const m = await buildManifest(h, lm.repo, lm.revision ?? "main", { ggufFile: lm.gguf });
        console.error(`ok    ${lm.slug}: ${summary(m)}`);
        entries.push({ slug: lm.slug, note: lm.note ?? null, manifest: m });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(`error ${lm.slug}: ${msg}`);
        entries.push({ slug: lm.slug, note: lm.note ?? null, error: msg });
      }
    }
    const out = { schema: "cusp.catalogue/1", readAt: new Date().toISOString(), source: "https://huggingface.co/api (read only)", models: entries };
    writeFileSync(f.out ?? "registry/launch-catalogue.json", JSON.stringify(out, null, 2) + "\n");
    return;
  }
  console.error("usage: cli.ts manifest <repo>[@revision] [--gguf FILE] [--provenance] [--out FILE] | catalogue [--in FILE] [--out FILE]");
  process.exit(2);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
