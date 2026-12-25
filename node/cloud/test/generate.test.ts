import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { generated, setupTemplate } from "../src/generate";
import { GPU_IMAGE } from "../src/spec";
import { userData } from "../src/userdata";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("templates and generated files are up to date (npm run --prefix node/cloud generate)", () => {
  for (const [path, text] of Object.entries(generated())) assert.equal(readFileSync(join(ROOT, path), "utf8"), text, path);
});

test("every path uses the published image, at this package's version", () => {
  const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
  const version = (JSON.parse(read("../package.json")) as { version: string }).version;
  assert.equal(GPU_IMAGE, `ghcr.io/adityaakr/cusp-node:${version}-cuda`);
  for (const cloud of ["aws", "gcp"]) assert.ok(read(`terraform/${cloud}/variables.tf`).includes(`default     = "${GPU_IMAGE}"`), cloud);
  const [repository, tag] = GPU_IMAGE.split(":");
  assert.ok(read("../../components/app/provider/HardwarePicker.tsx").includes(`const GPU_IMAGE = "${GPU_IMAGE}";`), "the app's Docker command");
  const dialog = read("../../components/sections/node/NodeSetup.tsx");
  for (const image of [GPU_IMAGE, GPU_IMAGE.replace(/-cuda$/, "")]) assert.ok(dialog.includes(`"${image}"`), `the home page dialog: ${image}`);
  assert.ok(read("helm/cusp-gpu-node/values.yaml").includes(`repository: ${repository}\n  tag: ${tag}\n`));
});

test("the Terraform template renders to exactly the script `cloud up` sends", () => {
  const swap = (s: string, from: string, to: string) => s.split(from).join(to);
  const render = (auto: boolean) => {
    let t = setupTemplate().replace(/%\{ if auto_update ~\}\n([\s\S]*?)%\{ endif ~\}\n/, (_, block: string) => (auto ? block : ""));
    t = swap(t, "$${", "\u0000");
    t = swap(t, "${env_file}", "A=1\nB=two");
    t = swap(t, "${image}", "a/b:1");
    t = swap(t, "${docker_log_options}", "--log-driver local");
    assert.ok(!t.includes("${"), "every template variable is known");
    return swap(t, "\u0000", "${");
  };
  for (const autoUpdate of [true, false]) assert.equal(render(autoUpdate), userData({ image: "a/b:1", env: { A: "1", B: "two" }, secrets: {} }, { autoUpdate, dockerLogOptions: "--log-driver local" }));
});
