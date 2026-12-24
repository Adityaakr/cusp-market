/** Every launcher against its provider's documented contract, from quote to teardown. No network, no accounts. */
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { cloud, readRecord } from "../src/command";
import { mockDeps, onlyFields, WALLET, type Call, type Handler } from "./mock";

const QWEN = "b968826d9c46dd6066d109eabc6255188de91218";

/** What every node must be told, whatever the provider's format. */
function checkEnv(env: Record<string, string>, signer: string): void {
  assert.equal(env.CUSP_PROVIDER, WALLET);
  assert.equal(env.VLLM_MODEL, "Qwen/Qwen3-8B");
  assert.equal(env.VLLM_REVISION, QWEN);
  assert.equal(env.VLLM_TOOL_PARSER, "hermes");
  assert.ok(Number(env.VLLM_MAX_MODEL_LEN) >= 8192);
  assert.ok(Number(env.CUSP_CAPACITY) >= 1);
  assert.equal((JSON.parse(env.CUSP_RECEIPT_KEY!) as number[]).length, 64);
  assert.ok(signer);
}

async function lifecycle(m: ReturnType<typeof mockDeps>, args: string[], id: string): Promise<{ signer: string }> {
  const code = await cloud(["up", "--model", "qwen/qwen3-8b", "--name", "n1", ...args], m.deps);
  assert.equal(code, 0, m.output());
  const rec = readRecord(m.deps, "n1")!;
  assert.equal(rec.id, id);
  assert.equal(rec.state, "up");
  const keyFile = join(m.deps.dir, "n1", "receipt-key.json");
  assert.equal(statSync(keyFile).mode & 0o777, 0o600);
  const secret = readFileSync(keyFile, "utf8").trim();
  assert.ok(!m.output().includes(secret.slice(1, 40)), "the receipt key is never printed");
  assert.equal(readFileSync(join(m.deps.dir, "n1", "cloud.json"), "utf8").includes(secret), false);
  assert.equal(await cloud(["list"], m.deps), 0);
  assert.match(m.output(), new RegExp(`n1 .*${id}`));
  assert.equal(await cloud(["down", "n1"], m.deps), 0, m.output());
  assert.equal(readRecord(m.deps, "n1")!.state, "down");
  assert.ok(existsSync(keyFile), "the key is kept: it can still fetch vouchers");
  return { signer: rec.signer };
}

test("runpod: v2 pods", async () => {
  let env: Record<string, string> = {};
  let deleted = false;
  const m = mockDeps({
    env: { RUNPOD_API_KEY: "rp-test-key" },
    answers: ["y"],
    http: (c) => {
      assert.equal(c.headers.authorization, "Bearer rp-test-key");
      const u = new URL(c.url);
      assert.equal(u.origin + u.pathname.slice(0, 4), "https://api.runpod.io/v2/");
      if (u.pathname === "/v2/catalog/gpus") {
        assert.equal(u.searchParams.get("include"), "AVAILABILITY");
        assert.equal(u.searchParams.get("product"), "POD");
        return { json: { gpus: [{ id: "NVIDIA GeForce RTX 4090", price: { secure: 0.89, community: 0.4 }, availability: "HIGH" }] } };
      }
      if (c.method === "POST" && u.pathname === "/v2/pods") {
        onlyFields(c.body, ["name", "image", "cloud", "gpu", "disk", "mounts", "env", "ports", "args", "entrypoint", "cmd", "startSsh", "stopAt", "restarts", "templateId"], ["name", "image", "gpu"]);
        assert.deepEqual(c.body.gpu, { id: "NVIDIA GeForce RTX 4090", count: 1, minCudaVersion: "13.2" });
        assert.deepEqual(c.body.ports, [], "a node needs no open port");
        assert.ok(c.headers["idempotency-key"]);
        env = c.body.env;
        return { status: 201, json: { id: "pod123", status: "PROVISIONING" } };
      }
      if (u.pathname === "/v2/pods/pod123" && c.method === "DELETE") return (deleted = true), { status: 204, text: "" };
      if (u.pathname === "/v2/pods/pod123") return deleted ? { status: 404, json: { title: "Not found" } } : { json: { status: "RUNNING" } };
      return undefined;
    },
  });
  const { signer } = await lifecycle(m, ["--provider", "runpod", "--gpu", "rtx4090"], "pod123");
  checkEnv(env, signer);
  assert.match(m.output(), /\$0\.89 an hour, \$649\.70 if left on for a month/);
});

test("vast: cheapest offer that has the right card and a new enough driver", async () => {
  let env: Record<string, string> = {};
  let up = true;
  const m = mockDeps({
    env: { VAST_API_KEY: "vast-test-key" },
    answers: ["y"],
    http: (c) => {
      assert.equal(c.headers.authorization, "Bearer vast-test-key");
      const path = new URL(c.url).pathname;
      if (path === "/api/v0/bundles/") {
        assert.equal(c.method, "POST");
        assert.deepEqual(c.body.gpu_name, { eq: "RTX 4090" });
        assert.deepEqual(c.body.cuda_max_good, { gte: 13.2 });
        return {
          json: {
            offers: [
              { id: 1, gpu_name: "RTX 4090", dph_total: 0.2, cuda_max_good: 12.4, reliability: 0.99 },
              { id: 2, gpu_name: "RTX 4090", dph_total: 0.41, cuda_max_good: 13.2, reliability: 0.991 },
              { id: 3, gpu_name: "RTX 4090", dph_total: 0.35, cuda_max_good: 13.3, reliability: 0.995, geolocation: "Sweden, SE" },
            ],
          },
        };
      }
      if (path === "/api/v0/asks/3/") {
        assert.equal(c.method, "PUT");
        onlyFields(c.body, ["image", "label", "disk", "runtype", "args", "env", "onstart", "target_state", "cancel_unavail"], ["image", "disk"]);
        assert.equal(c.body.cancel_unavail, true);
        const parts = (c.body.env as string).split(" ");
        assert.ok(parts.every((p, i) => (i % 2 === 0 ? p === "-e" : /^[A-Z_]+=\S+$/.test(p))), c.body.env);
        env = Object.fromEntries(parts.filter((_, i) => i % 2).map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
        return { json: { success: true, new_contract: 777 } };
      }
      if (path === "/api/v0/instances/777/") return c.method === "DELETE" ? ((up = false), { json: { success: true } }) : { json: { instances: up ? { actual_status: "running" } : null } };
      return undefined;
    },
  });
  const { signer } = await lifecycle(m, ["--provider", "vast", "--gpu", "rtx4090"], "777");
  checkEnv(env, signer);
});

/** Pull the env file back out of the first-boot script. */
const envOf = (script: string) => Object.fromEntries(/<<'CUSP_ENV'\n([\s\S]*?)\nCUSP_ENV/.exec(script)![1]!.split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

test("lambda: cloud-init on a region that has capacity", async () => {
  let script = "";
  let status = "booting";
  const m = mockDeps({
    env: { LAMBDA_API_KEY: "lambda-test-key" },
    answers: ["y"],
    http: (c) => {
      assert.equal(c.headers.authorization, "Bearer lambda-test-key");
      assert.ok(c.url.startsWith("https://cloud.lambda.com/api/v1/"));
      const path = c.url.slice("https://cloud.lambda.com/api/v1".length);
      if (path === "/instance-types") return { json: { data: { gpu_1x_a10: { instance_type: { price_cents_per_hour: 129, architecture: "x86_64" }, regions_with_capacity_available: [{ name: "us-west-1" }] } } } };
      if (path === "/instance-operations/launch") {
        onlyFields(c.body, ["region_name", "instance_type_name", "ssh_key_names", "file_system_names", "name", "image", "user_data", "tags"], ["region_name", "instance_type_name", "ssh_key_names"]);
        assert.deepEqual(c.body.ssh_key_names, ["laptop"]);
        assert.equal(c.body.region_name, "us-west-1");
        script = c.body.user_data;
        return { json: { data: { instance_ids: ["i-lambda"] } } };
      }
      if (path === "/instance-operations/terminate") return assert.deepEqual(c.body, { instance_ids: ["i-lambda"] }), (status = "terminating"), { json: { data: {} } };
      if (path === "/instances/i-lambda") return { json: { data: { status } } };
      return undefined;
    },
  });
  const { signer } = await lifecycle(m, ["--provider", "lambda", "--gpu", "a10", "--ssh-key", "laptop"], "i-lambda");
  checkEnv(envOf(script), signer);
  assert.match(m.output(), /\$1\.29 an hour/);
});

test("ionet: prepaid hours, secrets sent as secrets", async () => {
  let env: Record<string, string> = {};
  let gone = false;
  const m = mockDeps({
    env: { IONET_API_KEY: "io-test-key" },
    answers: ["y"],
    http: (c) => {
      assert.equal(c.headers["x-api-key"], "io-test-key");
      const path = new URL(c.url).pathname.replace("/enterprise/v1/io-cloud/caas", "");
      if (path === "/hardware") return { json: { data: [{ hardware_id: 12, hardware_name: "GeForce RTX 4090", brand_name: "NVIDIA", available: 3, price: 0.4, location: 7, max_gpus_per_container: 8 }, { hardware_id: 9, hardware_name: "RTX 4090 D", brand_name: "NVIDIA", available: 9, price: 0.1, max_gpus_per_container: 8 }] } };
      if (path === "/deploy") {
        onlyFields(c.body, ["resource_private_name", "node_pool_id", "duration_hours", "gpus_per_container", "hardware_id", "location_ids", "container_config", "registry_config"], ["resource_private_name", "duration_hours", "gpus_per_container", "hardware_id", "container_config", "registry_config"]);
        assert.equal(c.body.duration_hours, 24);
        assert.equal(c.body.hardware_id, 12);
        assert.deepEqual(c.body.location_ids, [7]);
        const cc = c.body.container_config;
        onlyFields(cc, ["replica_count", "traffic_port", "env_variables", "secret_env_variables", "entrypoint", "args", "command"], ["replica_count", "traffic_port"]);
        assert.equal(cc.env_variables.CUSP_RECEIPT_KEY, undefined);
        env = { ...cc.env_variables, ...cc.secret_env_variables };
        return { json: { status: "deployment requested", deployment_id: "dep-1" } };
      }
      if (path === "/deployment/dep-1") return c.method === "DELETE" ? ((gone = true), { json: { data: {} } }) : { json: { data: { status: gone ? "termination requested" : "running", compute_minutes_remaining: 1400 } } };
      return undefined;
    },
  });
  assert.equal(await cloud(["up", "--provider", "ionet", "--gpu", "rtx4090", "--name", "n0"], m.deps), 1);
  assert.match(m.output(), /--hours N/);
  const { signer } = await lifecycle(m, ["--provider", "ionet", "--gpu", "rtx4090", "--hours", "24"], "dep-1");
  checkEnv(env, signer);
  assert.match(m.output(), /24 h paid up front, about \$9\.60 in total/);
});

const bid = (provider: string, amount: string, state = "open") => ({ bid: { id: { owner: "me", dseq: "555", gseq: 1, oseq: 1, provider, bseq: 0 }, state, price: { denom: "uact", amount } } });

function akashHttp(bids: () => unknown[], seen: { sdl?: string; lease?: any; closed?: number }): Handler {
  return (c: Call) => {
    assert.equal(c.headers["x-api-key"], "akash-test-key");
    const u = new URL(c.url);
    assert.equal(u.origin, "https://console-api.akash.network");
    if (c.method === "POST" && u.pathname === "/v1/deployments") {
      onlyFields(c.body.data, ["sdl", "name", "secretEnv", "runtimeLimitHours"], ["sdl"]);
      assert.deepEqual(c.body.data.secretEnv, ["CUSP_RECEIPT_KEY"]);
      seen.sdl = c.body.data.sdl;
      return { status: 201, json: { data: { dseq: "555", manifest: "[]", signTx: { code: 0, transactionHash: "x", rawLog: "" } } } };
    }
    if (u.pathname === "/v1/bids") return assert.equal(u.searchParams.get("dseq"), "555"), { json: { data: bids() } };
    if (u.pathname === "/v1/leases") return (seen.lease = c.body), { json: { data: {} } };
    if (u.pathname === "/v1/deployments/555") return c.method === "DELETE" ? ((seen.closed = (seen.closed ?? 0) + 1), { json: { data: { success: true } } }) : { json: { data: { deployment: { state: seen.closed ? "closed" : "active" } } } };
    return undefined;
  };
}

test("akash: waits for bids, leases the cheapest open one", async () => {
  const seen: { sdl?: string; lease?: any; closed?: number } = {};
  let polls = 0;
  const m = mockDeps({ env: { AKASH_API_KEY: "akash-test-key" }, answers: ["y"], http: akashHttp(() => (++polls < 3 ? [] : [bid("akash1dear", "800"), bid("akash1cheap", "600"), bid("akash1gone", "100", "closed")]), seen) });
  const { signer } = await lifecycle(m, ["--provider", "akash", "--gpu", "rtx4090"], "555");
  assert.deepEqual(seen.lease, { leases: [{ dseq: "555", gseq: 1, oseq: 1, provider: "akash1cheap" }] });
  assert.match(m.output(), /\$0\.36 an hour/); // 600 uact x 600 blocks
  checkEnv(Object.fromEntries([...seen.sdl!.matchAll(/^      - '([A-Z_]+)=(.*)'$/gm)].map((x) => [x[1]!, x[2]!])), signer);
  assert.match(seen.sdl!, /- model: rtx4090/);
});

test("akash: no acceptable bid closes the deployment, so no deposit is left behind", async () => {
  const seen: { closed?: number } = {};
  const m = mockDeps({ env: { AKASH_API_KEY: "akash-test-key" }, http: akashHttp(() => [bid("akash1dear", "5000")], seen) });
  assert.equal(await cloud(["up", "--provider", "akash", "--gpu", "rtx4090", "--name", "n1", "--yes", "--max-price", "0.5"], m.deps), 1);
  assert.equal(seen.closed, 1);
  assert.match(m.output(), /raise --max-price/);
  assert.equal(readRecord(m.deps, "n1")!.state, "down");
});

test("modal: one warm container; secrets travel in the environment only", async () => {
  let stopped = false;
  const m = mockDeps({
    answers: ["y"],
    exec: (c) => {
      assert.equal(c.cmd, "modal");
      if (c.args[0] === "deploy") {
        const app = c.files[c.args[1]!]!;
        assert.match(app, /min_containers=1,\n\s+max_containers=1/);
        assert.match(app, /gpu="L4:1"/);
        assert.match(app, /from_local_environ\(\["CUSP_CLOUD_CUSP_RECEIPT_KEY"\]\)/);
        const key = c.env.CUSP_CLOUD_CUSP_RECEIPT_KEY!;
        assert.equal(JSON.parse(key).length, 64);
        assert.ok(!app.includes(key) && !c.args.join(" ").includes(key));
      }
      if (c.args[1] === "stop") stopped = assert.deepEqual(c.args, ["app", "stop", "--yes", "n1"]) === undefined;
      return { stdout: c.args[1] === "list" ? JSON.stringify([{ "App ID": "ap-1", Description: "n1", State: stopped ? "stopped" : "deployed" }]) : "" };
    },
  });
  await lifecycle(m, ["--provider", "modal", "--gpu", "l4"], "n1");
});

test("aws: a dry run checks permissions first; the launch uses the same arguments", async () => {
  let state = "running";
  const launches: string[][] = [];
  let script = "";
  const m = mockDeps({
    answers: ["y"],
    exec: (c) => {
      assert.equal(c.cmd, "aws");
      if (c.args[1] === "run-instances") {
        launches.push(c.args);
        if (c.args.includes("--dry-run")) return { code: 254, stderr: "An error occurred (DryRunOperation) when calling the RunInstances operation: Request would have succeeded, but DryRun flag is set." };
        script = c.files[c.args[c.args.indexOf("--user-data") + 1]!.replace("file://", "")]!;
        return { stdout: JSON.stringify({ Instances: [{ InstanceId: "i-0abc" }] }) };
      }
      if (c.args[1] === "terminate-instances") return (state = "shutting-down"), { stdout: "{}" };
      return { stdout: `${state}\n` };
    },
  });
  const { signer } = await lifecycle(m, ["--provider", "aws", "--gpu", "l4", "--region", "eu-west-1"], "i-0abc");
  assert.equal(launches.length, 2);
  assert.deepEqual(launches[0]!.slice(0, -1), launches[1]);
  const at = (f: string) => launches[1]![launches[1]!.indexOf(f) + 1];
  assert.equal(at("--region"), "eu-west-1");
  assert.equal(at("--instance-type"), "g6.2xlarge");
  assert.equal(at("--metadata-options"), "HttpTokens=required,HttpPutResponseHopLimit=1");
  checkEnv(envOf(script), signer);
  assert.ok(!launches[1]!.join(" ").includes(envOf(script).CUSP_RECEIPT_KEY!), "no key in the process list");
});

test("aws: a refused dry run starts nothing", async () => {
  const m = mockDeps({ answers: ["y"], exec: () => ({ code: 254, stderr: "An error occurred (VcpuLimitExceeded)" }) });
  assert.equal(await cloud(["up", "--provider", "aws", "--gpu", "l4"], m.deps), 1);
  assert.equal(m.execs.length, 1);
  assert.match(m.output(), /VcpuLimitExceeded/);
});

test("gcp: no service account, script passed as a file", async () => {
  let deleted = false;
  let script = "";
  const m = mockDeps({
    answers: ["y"],
    exec: (c) => {
      assert.equal(c.cmd, "gcloud");
      if (c.args[2] === "create") {
        assert.ok(c.args.includes("--no-service-account"));
        script = c.files[c.args[c.args.indexOf("--metadata-from-file") + 1]!.replace("user-data=", "")]!;
      }
      if (c.args[2] === "delete") deleted = true;
      if (c.args[2] === "describe" && c.args[1] === "instances") return deleted ? { code: 1, stderr: "The resource 'n1' was not found" } : { stdout: "RUNNING\n" };
      return { stdout: "{}" };
    },
  });
  const { signer } = await lifecycle(m, ["--provider", "gcp", "--gpu", "l4", "--region", "europe-west4-a"], "n1");
  checkEnv(envOf(script), signer);
});
