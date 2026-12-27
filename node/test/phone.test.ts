/** A node on a phone serves only while charging, on Wi-Fi and cool enough; it reads that from Termux:API. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { NodeConfig } from "../src/config";
import { generateKey } from "../src/keys";
import { DEFAULT_PHONE_POLICY, onAndroid, phoneGate, readPhoneConditions, type PhoneConditions } from "../src/phone";
import { runNode } from "../src/runner";
import { FakeEngine } from "./fake-engine";
import { MockGateway } from "./mock-gateway";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 5000, what = "condition"): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

const good: PhoneConditions = { charging: true, batteryPercent: 80, batteryTempC: 31.5, wifi: true };

test("Termux:API output is read: charging, battery and Wi-Fi", async () => {
  const run = async (cmd: string) =>
    cmd === "termux-battery-status"
      ? { health: "GOOD", percentage: 64, plugged: "PLUGGED_AC", status: "CHARGING", temperature: 33.2, current: 1200 }
      : { bssid: "aa:bb", ip: "192.168.1.20", link_speed_mbps: 433, ssid: "home", supplicant_state: "COMPLETED" };
  assert.deepEqual(await readPhoneConditions(run), { charging: true, batteryPercent: 64, batteryTempC: 33.2, wifi: true });

  const unplugged = async (cmd: string) => (cmd === "termux-battery-status" ? { percentage: 50, plugged: "UNPLUGGED", status: "DISCHARGING", temperature: 30 } : { ip: "0.0.0.0", supplicant_state: "DISCONNECTED" });
  assert.deepEqual(await readPhoneConditions(unplugged), { charging: false, batteryPercent: 50, batteryTempC: 30, wifi: false });

  assert.deepEqual(await readPhoneConditions(async () => null), { charging: null, batteryPercent: null, batteryTempC: null, wifi: null }, "no Termux:API: nothing is known");
});

test("the gate: charging, Wi-Fi and a cool battery, and it fails closed", () => {
  assert.equal(phoneGate(DEFAULT_PHONE_POLICY, good).ok, true);
  assert.match(phoneGate(DEFAULT_PHONE_POLICY, { ...good, charging: false }).reason, /not charging/);
  assert.match(phoneGate(DEFAULT_PHONE_POLICY, { ...good, wifi: false }).reason, /not on Wi-Fi/);
  assert.match(phoneGate(DEFAULT_PHONE_POLICY, { ...good, batteryTempC: 43 }).reason, /43\.0 °C, above 40 °C/);
  const unknown = phoneGate(DEFAULT_PHONE_POLICY, { charging: null, batteryPercent: null, batteryTempC: null, wifi: null });
  assert.equal(unknown.ok, false);
  assert.match(unknown.reason, /Termux:API/);
  assert.equal(phoneGate({ ...DEFAULT_PHONE_POLICY, whileCharging: false, onWifi: false }, { ...good, charging: false, wifi: false }).ok, true, "an owner can relax the policy in the config");
});

test("Android is recognised from the platform or Termux's environment", () => {
  assert.equal(onAndroid("android", {}), true);
  assert.equal(onAndroid("linux", { TERMUX_VERSION: "0.118.1" }), true);
  assert.equal(onAndroid("linux", { PREFIX: "/data/data/com.termux/files/usr" }), true);
  assert.equal(onAndroid("linux", {}), false);
  assert.equal(onAndroid("darwin", { PREFIX: "/opt/homebrew" }), false);
});

test("a phone node withdraws its models while unplugged and announces them again once charging", async () => {
  const g = new MockGateway({ heartbeatMs: 2000 });
  await g.start();
  const e = new FakeEngine();
  await e.start();
  let now: PhoneConditions = { ...good, charging: false };
  const logs: string[] = [];
  const config: NodeConfig = {
    v: 1,
    api: g.url,
    provider: generateKey().publicKey,
    authorityKeyPath: null,
    receiptKeyPath: "unused",
    engine: { kind: "llama.cpp", url: e.url, version: "b0000-fake" },
    gpuClass: "phone-sm8650-12gb",
    capacity: 1,
    models: [{ id: "qwen/qwen3-4b", manifestRoot: "2d4972f91e876cc47330bc22662415c8acb29fc955639f4201f84fc3f8c3e503", quantization: "bf16", kvCacheDtype: null, contextLength: 4096, maxOutput: 2048, supports: { tools: true, json: true, reasoning: true, logprobs: false }, engineModel: "qwen3-8b", repo: "unsloth/Qwen3-4B-GGUF", commit: null, file: "Qwen3-4B-BF16.gguf", source: "catalogue", weightsChecked: null }],
    statusPort: 0,
    rpc: null,
    createdAt: new Date().toISOString(),
    phone: { ...DEFAULT_PHONE_POLICY },
  };
  const n = runNode({ config, receiptKey: generateKey(), home: null, initialBackoffMs: 100, engineCheckMs: 60, loadingCheckMs: 30, phoneConditions: async () => now, log: (l) => logs.push(l) });
  const last = () => g.statusFrames.flatMap((f) => (f.t === "status" && f.load ? [f] : [])).at(-1);
  try {
    await g.waitConnected();
    assert.deepEqual(g.hello!.node.models, [], "an unplugged phone announces nothing");
    assert.ok(logs.some((l) => l.includes("phone: not serving: the phone is not charging")), logs.join("\n"));
    assert.ok(!logs.some((l) => l.includes("still loading")), "the engine is fine; only the phone gate is shut");

    now = good;
    await until(() => (last()?.models ?? []).length === 1, 3000, "announced once charging");
    assert.ok(logs.some((l) => l.startsWith("phone: serving again")));

    now = { ...good, batteryTempC: 45 };
    await until(() => last()?.models?.length === 0, 3000, "withdrawn when hot");
    assert.ok(logs.some((l) => l.includes("above 40 °C")));
  } finally {
    await n.stop();
    await g.stop();
    await e.stop();
  }
});
