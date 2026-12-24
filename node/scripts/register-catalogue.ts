/**
 * Register every catalogue build on the CUSP program v2 (devnet), so providers' `cusp-node register` finds them
 * and never has to pass --register-models. CUSP is the canonical registrar: run once per catalogue change.
 *
 *   npx tsx scripts/register-catalogue.ts --payer KEYPAIR.json [--api https://cusp-api.08quant.workers.dev]
 *       [--rpc https://api.devnet.solana.com] [--dry-run]
 *
 * Each entry is built from its pinned Hugging Face manifest and must hash to the catalogue's root; a derived build
 * (a GGUF of a base model) is registered after its base, which it names. Already registered builds are skipped.
 * Devnet only: the RPC's genesis hash is checked first.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { CuspProgramClient, LICENCE } from "@cusp/sdk/program";

import { buildManifest, HubClient } from "../../gateway/src/registry/hub";
import { fetchCatalogue, type CatalogueManifest } from "../src/catalog";
import { assertDevnet } from "../src/register";

// The program client (Anchor) decodes accounts with the SDK's own @solana/web3.js (1.x); hand it a Connection from
// that copy, not the root's 3.x, whose account data Anchor's layouts cannot read.
const web3 = createRequire(new URL("../../sdk/package.json", import.meta.url))("@solana/web3.js") as typeof import("@solana/web3.js");
const { Connection, Keypair, sendAndConfirmTransaction, Transaction } = web3;

const arg = (name: string, fallback?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const licenceClass = (c: string) => (c === "permissive" ? LICENCE.permissive : c === "copyleft" || c === "custom" ? LICENCE.openRestricted : c === "non-commercial" ? LICENCE.nonCommercial : LICENCE.unknown);

async function main(): Promise<void> {
  const payerPath = arg("payer");
  if (!payerPath) throw new Error("--payer KEYPAIR.json is required");
  const api = arg("api", "https://cusp-api.08quant.workers.dev")!;
  const rpc = arg("rpc", "https://api.devnet.solana.com")!;
  const dry = process.argv.includes("--dry-run");
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(payerPath, "utf8")) as number[]));
  const conn = new Connection(rpc, "confirmed");
  await assertDevnet(conn as Parameters<typeof assertDevnet>[0]);
  const client = new CuspProgramClient(conn);
  const hub = new HubClient();

  const builds: { id: string; m: CatalogueManifest }[] = [];
  for (const model of await fetchCatalogue(api)) for (const m of model.manifests) builds.push({ id: model.id, m });
  // Bases first: a derived build names its base, which must already be on chain.
  builds.sort((a, b) => Number(Boolean(a.m.base)) - Number(Boolean(b.m.base)));

  for (const { id, m } of builds) {
    const label = `${id} ${m.quantization} ${m.root.slice(0, 12)}…`;
    if (await client.fetchModel(m.root)) {
      console.log(`registered already  ${label}`);
      continue;
    }
    const man = await buildManifest(hub, m.repo, m.commit, { ggufFile: m.file ?? undefined });
    if (man.manifestRoot !== m.root) throw new Error(`${label}: ${m.repo}@${m.commit} hashes to ${man.manifestRoot}`);
    if (dry) {
      console.log(`would register      ${label} (${m.repo}${m.file ? ` ${m.file}` : ""}, licence ${man.licence.class})`);
      continue;
    }
    const ix = await client.registerModel(payer.publicKey, { manifestRoot: m.root, slug: id, hfRepo: m.repo, hfCommit: m.commit, weightsRoot: man.weightsRoot, licenceClass: licenceClass(man.licence.class), quantization: m.quantization, baseManifest: m.base ?? null });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [payer]);
    console.log(`registered          ${label} ${sig}`);
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? (process.env.DEBUG ? e.stack : e.message) : e);
  process.exitCode = 1;
});
