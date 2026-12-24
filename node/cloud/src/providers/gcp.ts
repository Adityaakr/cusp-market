/**
 * Google Cloud Compute Engine through the `gcloud` command and its own login. G2 (L4) and G4 (RTX PRO 6000) machines
 * run plain Ubuntu 24.04; the setup script installs the NVIDIA driver on first boot.
 */
import { redact, tool, type CloudProvider, type Ctx, type Plan } from "../provider";
import { gpuName, type LaunchSpec, MACHINE_DISK_GB } from "../spec";
import { userData } from "../userdata";

const how = "https://cloud.google.com/sdk/docs/install, then gcloud auth login and gcloud config set project";
const zoneOf = (s: { region?: string }, c?: Ctx) => s.region ?? c?.env.CLOUDSDK_COMPUTE_ZONE ?? "us-central1-a";

export function createInstance(s: LaunchSpec, zone: string, scriptPath: string): string[] {
  return [
    "compute", "instances", "create", s.name,
    "--zone", zone,
    "--machine-type", s.instanceType ?? gpuName(s, "gcp"),
    "--maintenance-policy", "TERMINATE",
    "--restart-on-failure",
    "--image-family", "ubuntu-2404-lts-amd64",
    "--image-project", "ubuntu-os-cloud",
    "--boot-disk-size", `${s.diskGb + MACHINE_DISK_GB}GB`,
    "--boot-disk-type", (s.instanceType ?? gpuName(s, "gcp")).startsWith("g4-") ? "hyperdisk-balanced" : "pd-ssd",
    // The node calls only the CUSP gateway and Hugging Face, so it gets no Google Cloud permissions.
    "--no-service-account", "--no-scopes",
    "--labels", `cusp-node=${s.name}`,
    "--metadata-from-file", `user-data=${scriptPath}`,
    "--format", "json",
  ];
}

export const gcp: CloudProvider = {
  id: "gcp",
  label: "Google Cloud",
  auth: { tool: "gcloud", how },
  multiGpu: false,
  plan: (s): Plan => ({ what: `gcloud ${createInstance(s, zoneOf(s), "user-data.sh").join(" ")}`, file: "user-data.sh", body: redact(userData(s), Object.values(s.secrets)) }),
  async quote(c, s) {
    const zone = zoneOf(s, c);
    const type = s.instanceType ?? gpuName(s, "gcp");
    await tool(c, "Google Cloud", "gcloud", ["compute", "machine-types", "describe", type, "--zone", zone, "--format", "json"], { how });
    return { usdPerHour: null, detail: `${type} in ${zone}; price: https://cloud.google.com/products/compute/pricing/accelerator-optimized`, pick: { region: zone } };
  },
  async up(c, s, q) {
    await c.withFile("user-data.sh", userData(s), (p) => tool(c, "Google Cloud", "gcloud", createInstance(s, q.pick!.region as string, p), { how, secrets: Object.values(s.secrets) }));
    return { id: s.name };
  },
  async status(c, id, r) {
    const out = await tool(c, "Google Cloud", "gcloud", ["compute", "instances", "describe", id, "--zone", zoneOf(r, c), "--format", "value(status)"], { how }).catch((e: Error) => {
      if (/was not found/.test(e.message)) return "deleted";
      throw e;
    });
    return { state: out.trim(), running: out.trim() === "RUNNING" };
  },
  async down(c, id, r) {
    await tool(c, "Google Cloud", "gcloud", ["compute", "instances", "delete", id, "--zone", zoneOf(r, c), "--quiet"], { how }).catch((e: Error) => {
      if (!/was not found/.test(e.message)) throw e;
    });
  },
};
