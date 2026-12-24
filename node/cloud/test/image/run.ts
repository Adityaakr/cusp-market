/**
 * Runs the all-in-one GPU image (node/cloud/docker) in Docker against a mock gateway, with a stub in place of vLLM:
 * loading, serving, crash restarts, key handling, graceful stop, and giving up on a model that cannot start.
 *
 *   docker build -f node/docker/Dockerfile -t cusp-node:local . && npm run --prefix node/cloud test:image
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { connect, createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { generateKey } from "../../../src/keys";
import { MockGateway } from "../../../test/mock-gateway";
import { CATALOG } from "../../../install/src/models";

const HERE = dirname(fileURLToPath(import.meta.url));
const run = promisify(execFile);
const docker = async (...a: string[]) => (await run("docker", a, { maxBuffer: 1 << 24 })).stdout.trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });
async function until(what: string, f: () => boolean | Promise<boolean>, ms = 25_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(100);
  }
}

/**
 * The mock gateway listens on this computer's loopback address. Docker Desktop and colima route host.docker.internal
 * there; on Linux it is the bridge address, so a relay passes connections on.
 */
async function fromContainer(url: string): Promise<{ url: string; close: () => void }> {
  if (process.platform !== "linux") return { url: url.replace("127.0.0.1", "host.docker.internal"), close: () => undefined };
  const target = Number(new URL(url).port);
  const relay = createServer((a) => {
    const b = connect(target, "127.0.0.1");
    a.on("error", () => b.destroy());
    b.on("error", () => a.destroy());
    a.pipe(b).pipe(a);
  });
  await new Promise<void>((r) => relay.listen(0, "0.0.0.0", () => r()));
  return { url: `http://host.docker.internal:${(relay.address() as { port: number }).port}`, close: () => relay.close() };
}

const BASE = process.env.CUSP_NODE_IMAGE ?? "cusp-node:local";
const ENGINE = "cusp-stub-vllm:test";
const IMAGE = "cusp-gpu-node:test";
const build = CATALOG.find((m) => m.id === "qwen/qwen3-8b")!.vllm!;
const names: string[] = [];

async function start(env: Record<string, string>, extra: string[] = []): Promise<string> {
  const name = `cusp-gpu-test-${process.pid}-${names.length}`;
  names.push(name);
  await docker("run", "-d", "--name", name, "--add-host", "host.docker.internal:host-gateway", ...extra, ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]), IMAGE);
  return name;
}
const exitCode = async (name: string) => {
  await until(`${name} exits`, async () => (await docker("inspect", "-f", "{{.State.Running}}", name)) === "false");
  return Number(await docker("inspect", "-f", "{{.State.ExitCode}}", name));
};
const logs = async (name: string) => {
  const r = await run("docker", ["logs", name], { maxBuffer: 1 << 24 });
  return r.stdout + r.stderr;
};

async function serving(): Promise<void> {
  const gw = new MockGateway({ heartbeatMs: 2000 });
  await gw.start();
  const link = await fromContainer(gw.url);
  const key = generateKey();
  const provider = generateKey().publicKey;
  const port = await freePort();
  const name = await start(
    { CUSP_API: link.url, CUSP_PROVIDER: provider, CUSP_RECEIPT_KEY: JSON.stringify([...key.secretKey]), VLLM_MODEL: build.repo, VLLM_REVISION: build.revision, VLLM_MAX_MODEL_LEN: "24576", CUSP_CAPACITY: "6", STUB_LOAD_MS: "4000", STUB_TOKEN_MS: "40" },
    ["-p", `127.0.0.1:${port}:8080`],
  );
  const phase = () => gw.statusFrames.flatMap((f) => (f.t === "status" && f.load ? [f.load.phase] : [])).at(-1) ?? gw.hello?.node.load?.phase;
  const health = (p: string) => fetch(`http://127.0.0.1:${port}${p}`).then((r) => r.status, () => 0);
  try {
    await gw.waitConnected(25_000);
    const hello = gw.hello!;
    assert.equal(hello.signer, key.publicKey, "the node signs with the key it was given");
    assert.equal(hello.provider, provider);
    assert.equal(hello.node.load?.phase, "loading");
    assert.deepEqual(hello.node.models, []);
    assert.deepEqual(hello.node.load?.pending.map((m) => [m.id, m.contextLength]), [["qwen/qwen3-8b", 24_576]]);
    assert.equal(hello.node.capacity, 6);
    assert.equal(await health("/healthz"), 200);
    assert.equal(await health("/readyz"), 503);
    console.log("✓ connects while loading, with nothing routable");

    await until("ready", () => phase() === "ready");
    assert.equal(await health("/readyz"), 200);
    const r = await gw.request({ messages: [{ role: "user", content: "hello from the gpu image" }] });
    assert.ok(r.check?.ok, JSON.stringify(r.check ?? r.error));
    assert.equal(r.receipt!.receipt.engineVersion, "0.35.0-stub");
    console.log("✓ serves with a valid receipt once vLLM answers");

    assert.equal(await docker("exec", name, "stat", "-c", "%a", "/data/node/receipt-key.json"), "600");
    const engineEnv = await docker("exec", name, "sh", "-c", "for p in /proc/[0-9]*; do if tr '\\0' ' ' <$p/cmdline | grep -q '[v]llm serve'; then tr '\\0' '\\n' <$p/environ; fi; done");
    assert.match(engineEnv, /VLLM_MODEL=/);
    assert.doesNotMatch(engineEnv, /CUSP_RECEIPT_KEY/);
    assert.ok(!(await logs(name)).includes([...key.secretKey].slice(0, 8).join(",")), "no key material in the logs");
    console.log("✓ the receipt key is owner-only on disk, and neither passed to the engine nor logged");

    await docker("exec", name, "sh", "-c", "for p in /proc/[0-9]*; do if tr '\\0' ' ' <$p/cmdline | grep -q '[v]llm serve'; then kill -9 ${p#/proc/}; fi; done");
    // The engine check runs every 30 s, so a crash that heals sooner may never be seen as `loading`; requests must work.
    await until("vLLM restarted", async () => (await gw.request({ messages: [{ role: "user", content: "again" }] })).check?.ok === true);
    console.log("✓ vLLM is restarted after a crash");

    const hellos = gw.hellos.length;
    await docker("exec", name, "sh", "-c", "for p in /proc/[0-9]*; do if tr '\\0' ' ' <$p/cmdline | grep -q '[c]usp-node start'; then kill -9 ${p#/proc/}; fi; done");
    await until("node reconnected", () => gw.hellos.length > hellos && gw.connected);
    assert.equal(gw.hellos.at(-1)!.signer, key.publicKey);
    await until("ready again", async () => (await health("/readyz")) === 200);
    console.log("✓ cusp-node is restarted after a crash, with the same key");

    const long = gw.request({ messages: [{ role: "user", content: Array.from({ length: 60 }, (_, i) => `w${i}`).join(" ") }], max_tokens: 60 });
    await sleep(400);
    const stop = docker("stop", "-t", "40", name);
    const done = await long;
    assert.ok(done.check?.ok, `an open request finishes during a stop: ${JSON.stringify(done.error)}`);
    await stop;
    assert.equal(await exitCode(name), 0);
    console.log("✓ docker stop drains the open request, then exits 0");
  } catch (e) {
    console.error(await logs(name));
    throw e;
  } finally {
    link.close();
    await gw.stop();
  }
}

/** As the Helm chart runs it: the key in a read-only file, no Linux capabilities, no way to gain any. */
async function hardened(): Promise<void> {
  const gw = new MockGateway();
  await gw.start();
  const link = await fromContainer(gw.url);
  const key = generateKey();
  const volume = `cusp-gpu-test-key-${process.pid}`;
  let name = "";
  try {
    await docker("run", "--rm", "-v", `${volume}:/k`, "-e", `K=${JSON.stringify([...key.secretKey])}`, "--entrypoint", "sh", ENGINE, "-c", 'printf %s "$K" >/k/key.json && chmod 400 /k/key.json');
    name = await start(
      { CUSP_API: link.url, CUSP_PROVIDER: generateKey().publicKey, CUSP_RECEIPT_KEY_FILE: "/etc/cusp/key.json", VLLM_MODEL: build.repo, VLLM_REVISION: build.revision, VLLM_MAX_MODEL_LEN: "24576", CUSP_CAPACITY: "2", STUB_LOAD_MS: "500" },
      ["--cap-drop", "ALL", "--security-opt", "no-new-privileges", "-v", `${volume}:/etc/cusp:ro`],
    );
    await gw.waitConnected(25_000);
    assert.equal(gw.hello!.signer, key.publicKey, "the node signs with the key in the file");
    await until("an answer", async () => (await gw.request({ messages: [{ role: "user", content: "hello" }] })).check?.ok === true);
    await docker("stop", "-t", "40", name);
    assert.equal(await exitCode(name), 0);
    console.log("✓ serves and stops cleanly with the key in a file and no Linux capabilities, as in the Helm chart");
  } catch (e) {
    if (name) console.error(await logs(name));
    throw e;
  } finally {
    link.close();
    await gw.stop();
    if (name) await docker("rm", "-f", "-v", name).catch(() => undefined);
    await docker("volume", "rm", volume).catch(() => undefined);
  }
}

async function refusals(): Promise<void> {
  const gw = new MockGateway();
  await gw.start();
  const link = await fromContainer(gw.url);
  try {
    const bad = await start({ VLLM_MODEL: build.repo, VLLM_REVISION: build.revision });
    assert.equal(await exitCode(bad), 64);
    assert.match(await logs(bad), /set CUSP_PROVIDER/);
    console.log("✓ a missing provider is refused with the reason");

    const broken = await start({ CUSP_API: link.url, CUSP_PROVIDER: generateKey().publicKey, VLLM_MODEL: build.repo, VLLM_REVISION: build.revision, STUB_EXIT: "1", CUSP_MAX_CRASHES: "3" });
    assert.equal(await exitCode(broken), 1);
    assert.match(await logs(broken), /crashed 3 times in a row .*does not fit this GPU/);
    console.log("✓ an engine that cannot start ends the container with advice instead of looping");
  } finally {
    link.close();
    await gw.stop();
  }
}

try {
  await docker("build", "-q", "-t", ENGINE, HERE);
  await docker("build", "-q", "-t", IMAGE, "--build-arg", `CUSP_NODE_IMAGE=${BASE}`, "--build-arg", `ENGINE_IMAGE=${ENGINE}`, join(HERE, "../../docker"));
  await Promise.all([serving(), hardened(), refusals()]);
  console.log("image: all checks passed");
} finally {
  for (const n of names) await docker("rm", "-f", "-v", n).catch(() => undefined);
}
