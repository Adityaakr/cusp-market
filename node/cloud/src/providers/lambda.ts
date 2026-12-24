/** Lambda on-demand instances. The machine is an Ubuntu VM set up by cloud-init. https://docs.lambda.ai/api/cloud */
import { api, credential, gone, jsonPlan, type CloudProvider, type Ctx } from "../provider";
import { gpuName, type LaunchSpec } from "../spec";
import { userData } from "../userdata";

const BASE = "https://cloud.lambda.com/api/v1";

type Types = Record<string, { instance_type: { price_cents_per_hour: number; specs?: { gpus?: number }; architecture?: string }; regions_with_capacity_available: { name: string }[] }>;

const type = (s: LaunchSpec) => s.instanceType ?? gpuName(s, "lambda");
const body = (s: LaunchSpec, region: string) => ({ region_name: region, instance_type_name: type(s), ssh_key_names: [s.sshKey ?? "{your SSH key's name}"], name: s.name, user_data: userData(s) });

const auth = (c: Ctx) => {
  const key = credential(c, lambda);
  return { key, headers: { authorization: `Bearer ${key}` } };
};

export const lambda: CloudProvider = {
  id: "lambda",
  label: "Lambda",
  auth: { env: "LAMBDA_API_KEY", how: "https://cloud.lambda.com/api-keys" },
  multiGpu: false,
  plan: (s, q) => jsonPlan(`POST ${BASE}/instance-operations/launch`, "lambda-launch.json", body(s, (q?.pick?.region as string) ?? s.region ?? "{region with capacity}"), s),
  async quote(c, s) {
    const { key, headers } = auth(c);
    if (!s.sshKey) throw new Error("Lambda needs an SSH key registered with your account: pass its name with --ssh-key");
    const t = (await api<{ data: Types }>(c, "Lambda", key, "GET", `${BASE}/instance-types`, { headers })).data[type(s)];
    if (!t) throw new Error(`Lambda does not offer ${type(s)}; see https://lambda.ai/pricing, and use --instance-type`);
    if (t.instance_type.architecture && t.instance_type.architecture !== "x86_64") throw new Error(`${type(s)} is an ${t.instance_type.architecture} machine; the GPU image is built for x86_64`);
    const regions = t.regions_with_capacity_available.map((r) => r.name);
    const region = s.region ? regions.find((r) => r === s.region) : regions[0];
    if (!region) throw new Error(`Lambda has no ${type(s)} free${s.region ? ` in ${s.region}` : ""} right now${regions.length ? `; free in ${regions.join(", ")}` : ""}`);
    return { usdPerHour: t.instance_type.price_cents_per_hour / 100, detail: `${type(s)} in ${region}`, pick: { region } };
  },
  async up(c, s, q) {
    const { key, headers } = auth(c);
    const r = await api<{ data: { instance_ids: string[] } }>(c, "Lambda", key, "POST", `${BASE}/instance-operations/launch`, { headers, body: body(s, q.pick!.region as string), secrets: Object.values(s.secrets) });
    const id = r.data.instance_ids[0];
    if (!id) throw new Error("Lambda accepted the launch but returned no instance; check https://cloud.lambda.com/instances");
    return { id };
  },
  async status(c, id) {
    const { key, headers } = auth(c);
    try {
      const r = await api<{ data: { status: string } }>(c, "Lambda", key, "GET", `${BASE}/instances/${encodeURIComponent(id)}`, { headers });
      return { state: r.data.status, running: r.data.status === "active" };
    } catch (e) {
      if (gone(e)) return { state: "deleted", running: false };
      throw e;
    }
  },
  async down(c, id) {
    const { key, headers } = auth(c);
    await api(c, "Lambda", key, "POST", `${BASE}/instance-operations/terminate`, { headers, body: { instance_ids: [id] } }).catch((e) => {
      if (!gone(e)) throw e;
    });
  },
};
