/** Runpod Pods, REST API v2 (v1 was retired on 2026-11-15). https://docs.runpod.io/api-reference/pods */
import { randomUUID } from "node:crypto";

import { api, credential, gone, jsonPlan, type CloudProvider, type Ctx } from "../provider";
import { allEnv, gpuName, MIN_CUDA, type LaunchSpec } from "../spec";

const BASE = "https://api.runpod.io/v2";

interface GpuType {
  id: string;
  price?: { secure?: number | null; community?: number | null };
  availability?: string;
}

const body = (s: LaunchSpec) => ({
  name: s.name,
  image: s.image,
  cloud: s.community ? "COMMUNITY" : "SECURE",
  gpu: { id: gpuName(s, "runpod"), count: s.gpus, minCudaVersion: MIN_CUDA },
  disk: s.diskGb,
  env: allEnv(s),
  // The node dials out: no port is published. The image restarts its own programs and only exits when it gives up.
  ports: [],
  restarts: { policy: "ON_FAILURE", max: 3 },
});

const auth = (c: Ctx) => {
  const key = credential(c, runpod);
  return { key, headers: { authorization: `Bearer ${key}` } };
};

export const runpod: CloudProvider = {
  id: "runpod",
  label: "Runpod",
  auth: { env: "RUNPOD_API_KEY", how: "https://console.runpod.io/user/settings, with permission for Pods" },
  multiGpu: true,
  plan: (s) => jsonPlan(`POST ${BASE}/pods`, "runpod-pod.json", body(s), s),
  async quote(c, s) {
    const { key, headers } = auth(c);
    const want = gpuName(s, "runpod");
    const r = await api<{ gpus: GpuType[] }>(c, "Runpod", key, "GET", `${BASE}/catalog/gpus?include=AVAILABILITY&product=POD&minCudaVersion=${MIN_CUDA}`, { headers });
    const g = r.gpus.find((x) => x.id === want);
    if (!g) throw new Error(`Runpod does not list ${want} right now`);
    if (g.availability === "NONE") throw new Error(`Runpod has no ${want} free on hosts with CUDA ${MIN_CUDA} or newer; try another --gpu`);
    const each = s.community ? g.price?.community : g.price?.secure;
    return { usdPerHour: each ? each * s.gpus : null, detail: `${s.community ? "community" : "secure"} cloud, availability ${(g.availability ?? "unknown").toLowerCase()}` };
  },
  async up(c, s) {
    const { key, headers } = auth(c);
    const r = await api<{ id: string; status?: string; cost?: unknown }>(c, "Runpod", key, "POST", `${BASE}/pods`, { headers: { ...headers, "idempotency-key": randomUUID() }, body: body(s), secrets: Object.values(s.secrets) });
    return { id: r.id, detail: r.status };
  },
  async status(c, id) {
    const { key, headers } = auth(c);
    try {
      const r = await api<{ status: string }>(c, "Runpod", key, "GET", `${BASE}/pods/${encodeURIComponent(id)}`, { headers });
      return { state: r.status, running: r.status === "RUNNING" };
    } catch (e) {
      if (gone(e)) return { state: "deleted", running: false };
      throw e;
    }
  },
  async down(c, id) {
    const { key, headers } = auth(c);
    await api(c, "Runpod", key, "DELETE", `${BASE}/pods/${encodeURIComponent(id)}`, { headers }).catch((e) => {
      if (!gone(e)) throw e;
    });
  },
};
