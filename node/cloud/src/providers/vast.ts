/** Vast.ai marketplace: search the offers, rent the cheapest one that qualifies. https://docs.vast.ai/api-reference */
import { api, credential, gone, jsonPlan, type CloudProvider, type Ctx } from "../provider";
import { allEnv, gpuName, MIN_CUDA, type LaunchSpec } from "../spec";

const BASE = "https://console.vast.ai/api/v0";

interface Offer {
  id: number;
  gpu_name: string;
  dph_total: number;
  reliability?: number;
  cuda_max_good?: number;
  geolocation?: string;
}

const search = (s: LaunchSpec) => ({
  gpu_name: { eq: gpuName(s, "vast") },
  num_gpus: { eq: s.gpus },
  // Megabytes. Tells an 80 GB A100 from a 40 GB one of the same name.
  gpu_ram: { gte: Math.floor(s.gpu.memoryGiB * 1024 * 0.95) },
  cuda_max_good: { gte: Number(MIN_CUDA) },
  disk_space: { gte: s.diskGb },
  inet_down: { gte: 200 },
  reliability: { gte: 0.98 },
  verified: { eq: true },
  rentable: { eq: true },
  type: "ondemand",
  order: [["dph_total", "asc"]],
  limit: 10,
});

const body = (s: LaunchSpec) => ({
  image: s.image,
  label: s.name,
  disk: s.diskGb,
  runtype: "args",
  args: [],
  env: Object.entries(allEnv(s)).map(([k, v]) => `-e ${k}=${v}`).join(" "),
  target_state: "running",
  // Without this, a machine that cannot start now stays rented and starts billing later.
  cancel_unavail: true,
});

const auth = (c: Ctx) => {
  const key = credential(c, vast);
  return { key, headers: { authorization: `Bearer ${key}` } };
};

export const vast: CloudProvider = {
  id: "vast",
  label: "Vast.ai",
  auth: { env: "VAST_API_KEY", how: "https://cloud.vast.ai/manage-keys" },
  multiGpu: false,
  plan: (s, q) => jsonPlan(`PUT ${BASE}/asks/${q?.pick?.offer ?? "{offer id from the search}"}/`, "vast-instance.json", body(s), s),
  async quote(c, s) {
    const { key, headers } = auth(c);
    const r = await api<{ offers: Offer[] }>(c, "Vast.ai", key, "POST", `${BASE}/bundles/`, { headers, body: search(s) });
    // Trust the filter, but check what matters: a wrong card or an old driver wastes the rent.
    const ok = r.offers.filter((o) => o.gpu_name === gpuName(s, "vast") && (o.cuda_max_good ?? 0) >= Number(MIN_CUDA)).sort((a, b) => a.dph_total - b.dph_total);
    const best = ok[0];
    if (!best) throw new Error(`Vast.ai has no verified ${gpuName(s, "vast")} with CUDA ${MIN_CUDA}, ${s.diskGb} GB of disk and 98% reliability right now; try another --gpu`);
    return { usdPerHour: best.dph_total, detail: `offer ${best.id}, reliability ${((best.reliability ?? 0) * 100).toFixed(1)}%${best.geolocation ? `, ${best.geolocation}` : ""}`, pick: { offer: best.id } };
  },
  async up(c, s, q) {
    const { key, headers } = auth(c);
    const r = await api<{ success: boolean; new_contract?: number; msg?: string }>(c, "Vast.ai", key, "PUT", `${BASE}/asks/${q.pick!.offer}/`, { headers, body: body(s), secrets: Object.values(s.secrets) });
    if (!r.success || !r.new_contract) throw new Error(`Vast.ai did not rent the machine: ${r.msg ?? "the offer is gone"}; run the command again to pick another`);
    return { id: String(r.new_contract) };
  },
  async status(c, id) {
    const { key, headers } = auth(c);
    try {
      const r = await api<{ instances: { actual_status: string | null; cur_state?: string } | null }>(c, "Vast.ai", key, "GET", `${BASE}/instances/${encodeURIComponent(id)}/`, { headers });
      if (!r.instances) return { state: "deleted", running: false };
      const state = r.instances.actual_status ?? r.instances.cur_state ?? "creating";
      return { state, running: state === "running" };
    } catch (e) {
      if (gone(e)) return { state: "deleted", running: false };
      throw e;
    }
  },
  async down(c, id) {
    const { key, headers } = auth(c);
    await api(c, "Vast.ai", key, "DELETE", `${BASE}/instances/${encodeURIComponent(id)}/`, { headers }).catch((e) => {
      if (!gone(e)) throw e;
    });
  },
};
