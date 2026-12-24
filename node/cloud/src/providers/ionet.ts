/** io.net Containers as a Service. Paid up front by the hour. https://io.net/docs/reference/caas */
import { api, credential, gone, jsonPlan, type CloudProvider, type Ctx } from "../provider";
import { gpuName, HEALTH_PORT, type LaunchSpec } from "../spec";

const BASE = "https://api.io.solutions/enterprise/v1/io-cloud/caas";

interface Hardware {
  hardware_id: number | string;
  hardware_name: string;
  brand_name: string;
  available: number;
  price: number;
  location?: string | number | null;
  max_gpus_per_container: number;
}

const plain = (x: string) => x.toLowerCase().replace(/nvidia|geforce|[^a-z0-9]/g, "");

const body = (s: LaunchSpec, hardware: number | string, location?: number) => ({
  resource_private_name: s.name,
  duration_hours: s.hours ?? 1,
  gpus_per_container: s.gpus,
  hardware_id: typeof hardware === "string" && /^\d+$/.test(hardware) ? Number(hardware) : hardware,
  ...(location === undefined ? {} : { location_ids: [location] }),
  // io.net requires an HTTP server on one port; the image serves /healthz and /metrics there.
  container_config: { replica_count: 1, traffic_port: HEALTH_PORT, env_variables: s.env, secret_env_variables: s.secrets },
  registry_config: { image_url: s.image },
});

const auth = (c: Ctx) => {
  const key = credential(c, ionet);
  return { key, headers: { "x-api-key": key } };
};

export const ionet: CloudProvider = {
  id: "ionet",
  label: "io.net",
  auth: { env: "IONET_API_KEY", how: "https://cloud.io.net, API keys, for the io.cloud project" },
  multiGpu: false,
  plan: (s, q) => jsonPlan(`POST ${BASE}/deploy`, "ionet-deploy.json", body(s, (q?.pick?.hardware as number) ?? "{hardware_id from GET /hardware}", q?.pick?.location as number | undefined), s),
  async quote(c, s) {
    const { key, headers } = auth(c);
    if (!s.hours) throw new Error("io.net is paid up front: say for how long with --hours N");
    const want = plain(gpuName(s, "ionet"));
    const r = await api<{ data: Hardware[] }>(c, "io.net", key, "GET", `${BASE}/hardware`, { headers });
    const best = r.data.filter((h) => plain(h.hardware_name) === want && h.available > 0 && h.max_gpus_per_container >= s.gpus).sort((a, b) => a.price - b.price)[0];
    if (!best) throw new Error(`io.net has no ${gpuName(s, "ionet")} free right now; try another --gpu`);
    const loc = best.location != null && /^\d+$/.test(String(best.location)) ? Number(best.location) : undefined;
    const usd = best.price * s.gpus;
    return { usdPerHour: usd, detail: `${s.hours} h paid up front, about $${(usd * s.hours).toFixed(2)} in total; the node stops when they run out`, pick: { hardware: best.hardware_id, ...(loc === undefined ? {} : { location: loc }) } };
  },
  async up(c, s, q) {
    const { key, headers } = auth(c);
    const r = await api<{ deployment_id: string; status?: string }>(c, "io.net", key, "POST", `${BASE}/deploy`, { headers, body: body(s, q.pick!.hardware as number, q.pick!.location as number | undefined), secrets: Object.values(s.secrets) });
    return { id: r.deployment_id, detail: r.status };
  },
  async status(c, id) {
    const { key, headers } = auth(c);
    try {
      const r = await api<{ data: { status: string; compute_minutes_remaining?: number } }>(c, "io.net", key, "GET", `${BASE}/deployment/${encodeURIComponent(id)}`, { headers });
      const left = r.data.compute_minutes_remaining;
      return { state: `${r.data.status}${left !== undefined ? `, ${left} min left` : ""}`, running: r.data.status === "running" };
    } catch (e) {
      if (gone(e)) return { state: "deleted", running: false };
      throw e;
    }
  },
  async down(c, id) {
    const { key, headers } = auth(c);
    await api(c, "io.net", key, "DELETE", `${BASE}/deployment/${encodeURIComponent(id)}`, { headers }).catch((e) => {
      if (!gone(e)) throw e;
    });
  },
};
