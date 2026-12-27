/** Phones: Android in Termux is detected, gets phone models only, with a speed estimate; desktop models are refused. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { catalogMain, catalogRows, measuredLike, parseCatalogArgs, renderCatalog, type Insight } from "../src/catalog-cmd";
import { describeHardware, detectHardware, parseMeminfo, phoneRamTier, socFromCpuinfo, type Probe } from "../src/hardware";
import { bandwidthGBps, CATALOG, earningsPerDay, estimateTps, fitOf, fitting, machineOf, phoneOf, recommend, type CatalogModel } from "../src/models";

const GiB = 1024 ** 3;
const meminfo = (gb: number) => `MemTotal:       ${Math.round(gb * 0.94 * 1024 * 1024)} kB\nMemFree:          812344 kB\n`;

function android(over: { gb?: number; props?: Record<string, string>; cpuinfo?: string; env?: Record<string, string> } = {}): Probe {
  const props = over.props ?? { "ro.soc.model": "SM8650", "ro.board.platform": "pineapple" };
  return {
    platform: "android",
    arch: "arm64",
    osRelease: "5.15.123-android14",
    cpuModel: "",
    cpuCores: 8,
    ramBytes: (over.gb ?? 12) * 0.94 * GiB,
    run: async (cmd, args) => (cmd === "getprop" ? (props[args[0]!] ?? "") : null),
    readText: async (p) => (p === "/proc/meminfo" ? meminfo(over.gb ?? 12) : p === "/proc/cpuinfo" ? (over.cpuinfo ?? null) : null),
    env: over.env ?? { TERMUX_VERSION: "0.118.1", PREFIX: "/data/data/com.termux/files/usr" },
  };
}

/** A phone model like the 1-bit ones, for tests that need one before the catalogue gains them. */
const PHONE_MODEL: CatalogModel = {
  ...CATALOG.find((m) => m.id === "qwen/qwen3-4b")!,
  id: "test/phone-1bit-8b",
  label: "Phone 8B 1-bit",
  tier: "phone",
  paramsB: 8,
  launch: false,
  ollama: { pull: "hf.co/test/phone-1bit-8b-gguf:Q1_0", quantization: "1bit", downloadGiB: 1.15, needGiB: 2.2, manifestRoot: "a".repeat(64), engines: ["llama.cpp"], needs: "a llama.cpp build with 1-bit kernels" },
  vllm: null,
  mlx: undefined,
};
const BIG_PHONE_UNFRIENDLY = CATALOG.find((m) => m.id === "qwen/qwen3-4b")!;

test("RAM tiers and the SoC are read the way Android reports them", () => {
  assert.equal(parseMeminfo(meminfo(12)), Math.round(12 * 0.94 * 1024));
  assert.equal(parseMeminfo("nothing"), null);
  assert.deepEqual([5.6, 7.4, 11.2, 15.1, 3.7].map((g) => phoneRamTier(g * 1024)), [6, 8, 12, 16, 4]);
  assert.equal(socFromCpuinfo("processor\t: 0\nHardware\t: Qualcomm Technologies, Inc SM8550\n"), "SM8550");
  assert.equal(socFromCpuinfo("Hardware\t: MT6989\n"), "MT6989");
  assert.equal(socFromCpuinfo("processor : 0\n"), null);
});

test("Termux on an Android phone is detected as a phone, with its chip and RAM tier", async () => {
  const h = await detectHardware(android());
  assert.deepEqual(h.phone, { platform: "android", soc: "SM8650", ramTierGB: 12, termux: true });
  assert.equal(h.accelerator, "cpu");
  assert.equal(h.gpuClass, "phone-sm8650-12gb");
  assert.equal(h.modelMemoryMiB, Math.floor(6.6e9 / 1048576), "about 55% of a 12 GB phone: 6.6 GB");
  assert.match(describeHardware(h), /Android phone \(Termux\), SM8650, 8 cores, 12 GB RAM/);

  const mtk = await detectHardware(android({ gb: 8, props: {}, cpuinfo: "Hardware\t: MT6983\n" }));
  assert.equal(mtk.gpuClass, "phone-mt6983-8gb", "no ro.soc.model: the cpuinfo Hardware line");
  const board = await detectHardware(android({ gb: 6, props: { "ro.board.platform": "lahaina" } }));
  assert.equal(board.gpuClass, "phone-lahaina-6gb", "else the board platform");

  const termuxOnly = await detectHardware({ ...android(), platform: "linux" });
  assert.ok(termuxOnly.phone, "Node in Termux may say linux: TERMUX_VERSION still marks the phone");
  const desktop = await detectHardware({ ...android(), platform: "linux", env: {} });
  assert.equal(desktop.phone, undefined, "an aarch64 Linux server is not a phone");
});

test("a phone is offered phone models only; a computer model is refused with a reason", async () => {
  const phone = phoneOf(12);
  const ok = fitOf(PHONE_MODEL, phone);
  assert.equal(ok.fit, "yes");
  assert.equal(ok.refused, undefined);
  const no = fitOf(BIG_PHONE_UNFRIENDLY, phone);
  assert.equal(no.fit, "no");
  assert.equal(no.refused, "made for computers, not phones");
  assert.equal(fitOf(PHONE_MODEL, machineOf("apple", 24)).fit, "yes", "a computer may serve a phone model");

  const h = await detectHardware(android());
  assert.deepEqual(fitting(h).filter((m) => m.tier !== "phone" && !m.phone), [], "fitting() never offers a desktop model to a phone");
  assert.ok(fitting(h).length > 0, "a 12 GB phone is offered the phone models");
  const rec = recommend(h);
  assert.ok(rec && (rec.model.tier === "phone" || rec.model.phone), "a phone is recommended a model measured on phones");
  assert.ok(rec!.model.phone?.fitsGB.includes(12), `${rec!.model.id} fits a 12 GB phone`);

  const rows = catalogRows(phone, {}, [PHONE_MODEL, BIG_PHONE_UNFRIENDLY]);
  assert.equal(rows.find((r) => r.id === PHONE_MODEL.id)!.fit, "yes");
  assert.ok(rows.find((r) => r.id === BIG_PHONE_UNFRIENDLY.id)!.notes.includes("made for computers, not phones"));
  assert.deepEqual(rows.find((r) => r.id === PHONE_MODEL.id)!.engines, ["llama.cpp"]);

  const small = fitOf(PHONE_MODEL, phoneOf(4));
  assert.notEqual(small.fit, "yes", "a 4 GB phone (2.2 GB budget) is too tight for a 2.2 GiB need");
});

test("speed estimates: bandwidth over the weights read per token, and mixture-of-experts reads only the active part", () => {
  assert.ok(bandwidthGBps(phoneOf(6)) < bandwidthGBps(phoneOf(16)));
  assert.equal(bandwidthGBps({ ...machineOf("apple", 24), gpuClass: "apple-m5-24gb" }), 153);
  assert.ok(bandwidthGBps({ ...machineOf("apple", 128), gpuClass: "apple-m4-max-128gb" }) > 400);

  const phone = phoneOf(12);
  const tps = estimateTps(PHONE_MODEL, fitOf(PHONE_MODEL, phone).best, phone)!;
  assert.ok(tps >= 15 && tps <= 40, `a 1.15 GB model on a 60 GB/s phone: ${tps} tok/s`);
  const mac = { ...machineOf("apple", 24), gpuClass: "apple-m5-24gb" };
  const dense = CATALOG.find((m) => m.id === "qwen/qwen3-8b")!;
  const moe = CATALOG.find((m) => m.id === "openai/gpt-oss-20b")!;
  const d = estimateTps(dense, fitOf(dense, mac).best, mac)!;
  const e = estimateTps(moe, fitOf(moe, mac).best, mac)!;
  assert.ok(e > d, `gpt-oss reads 3.6B of 21B per token, so it outruns dense 8B: ${e} vs ${d}`);
  assert.equal(estimateTps(BIG_PHONE_UNFRIENDLY, null, phone), null);
});

test("earnings come only from real paid demand: a day of the last 7 days' paid output, shared, at the price", () => {
  // 7M paid tokens in 7 days, 3 nodes serving now plus this one: 250k tokens a day at US$0.20 per 1M.
  assert.equal(earningsPerDay(7_000_000, 3, 30, 0.2), (250_000 * 0.2) / 1e6);
  assert.equal(earningsPerDay(0, 3, 30, 0.2), null, "no paid demand: no figure at all, not zero and not a guess");
  assert.equal(earningsPerDay(7e12, 0, 30, 0.2), (30 * 86_400 * 0.2) / 1e6, "never more than this node can generate");
});

test("measured speed on devices like this one beats the estimate, and earnings use the providers' price", async () => {
  const ins: Insight = { model: "qwen/qwen3-8b", measured: [{ gpu_class: "apple-m5-24gb", nodes: 3, tps_p50: 28 }, { gpu_class: "apple-m5-32gb", nodes: 1, tps_p50: 32 }, { gpu_class: "rtx-4090-24gb", nodes: 2, tps_p50: 95 }], paid_requests_7d: 500, paid_completion_tokens_7d: 2_000_000, live_nodes: 3, price_out_micro: { lowest: "150000", median: "180000" } };
  assert.deepEqual(measuredLike(ins, "apple-m5-24gb"), { tps: 28, nodes: 3 }, "the exact class first");
  assert.deepEqual(measuredLike(ins, "apple-m5-16gb"), { tps: 29, nodes: 4 }, "else the same chip with any memory");
  assert.equal(measuredLike(ins, "apple-m3-24gb"), null);

  const mac = { ...machineOf("apple", 24), gpuClass: "apple-m5-24gb" };
  const rows = catalogRows(mac, {}, CATALOG, [ins]);
  const q = rows.find((r) => r.id === "qwen/qwen3-8b")!;
  assert.deepEqual([q.tps, q.tpsSource, q.measuredNodes, q.priceOut, q.priceSource], [28, "measured", 3, 0.18, "providers"]);
  assert.ok(q.notes.includes("speed measured on 3 devices like this one"));
  assert.equal(q.earnPerDay, Math.round(((2_000_000 / 7 / 4) * 0.18) / 1e6 * 100) / 100);
  assert.equal(q.paidDemand, true);
  const four = rows.find((r) => r.id === "qwen/qwen3-4b")!;
  assert.equal(four.tpsSource, "estimate");
  assert.deepEqual([four.earnPerDay, four.paidDemand], [null, false], "no paid demand for it: no earnings figure");

  const out: string[] = [];
  assert.equal(await catalogMain(["--accelerator", "apple", "--memory", "24", "--wide"], null, (s) => out.push(s), false, async () => [ins]), 0);
  const text = out.join("\n");
  assert.match(text, /TOK\/S/);
  assert.match(text, /USDC\/DAY/);
  assert.match(text, /an estimate from the last 7 days of paid demand/);
  assert.match(text, /no paid demand yet/);
  // Real but tiny demand (700 paid tokens in a week) is shown as under a cent, never as ~0.00.
  const tiny = catalogRows(mac, {}, CATALOG, [{ ...ins, paid_completion_tokens_7d: 700 }]).filter((r) => r.id === "qwen/qwen3-8b");
  assert.equal(tiny[0].earnPerDay, 0);
  assert.match(renderCatalog(tiny, "this Mac"), /<0\.01/);
  assert.doesNotMatch(renderCatalog(tiny, "this Mac"), /~0\.00/);
  assert.match(text, /\d+ est /, "an estimated speed says so");
  const off: string[] = [];
  let asked = false;
  await catalogMain(["--offline"], null, (s) => off.push(s), false, async () => ((asked = true), [ins]));
  assert.equal(asked, false, "--offline asks the gateway nothing");
  assert.doesNotMatch(off.join("\n"), /USDC\/DAY/);
});

test("the catalogue can be graded for a phone from the command line", async () => {
  assert.deepEqual(parseCatalogArgs(["--accelerator", "phone", "--memory", "8"]).accelerator, "phone");
  const out: string[] = [];
  assert.equal(await catalogMain(["--accelerator", "phone", "--memory", "8", "--wide"], null, (s) => out.push(s), false), 0);
  assert.match(out.join("\n"), /Graded for a phone with 8 GB of RAM: about 4 GB for a model, phone models only/);
  assert.match(out.join("\n"), /made for computers, not phones/);
});
