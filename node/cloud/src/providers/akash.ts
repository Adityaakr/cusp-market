/**
 * Akash through the Console API: post the deployment, take the cheapest bid, sign the lease.
 * Prices on Akash are per block (about 6 seconds) in uact, millionths of a US-dollar-pegged credit.
 * https://akash.network/docs/api-documentation/console-api
 */
import { api, credential, gone, redact, type CloudProvider, type Ctx, type Plan } from "../provider";
import { listPrice } from "../gpus";
import { allEnv, gpuName, HEALTH_PORT, type LaunchSpec } from "../spec";

const BASE = "https://console-api.akash.network/v1";
export const BLOCKS_PER_HOUR = 600;
const usdPerHour = (uactPerBlock: number) => (uactPerBlock * BLOCKS_PER_HOUR) / 1e6;

interface Bid {
  bid: { id: { dseq: string; gseq: number; oseq: number; provider: string }; state: string; price: { denom: string; amount: string } };
}

/** The most we offer to pay: `--max-price`, else half as much again as the median price. */
const ceiling = (s: LaunchSpec) => s.maxPrice ?? (listPrice("akash", s.gpu.id) ?? 3) * 1.5;

export function sdl(s: LaunchSpec): string {
  const q = (v: string) => `'${v}'`; // spec.ts refuses values with quotes
  return `version: "2.0"
services:
  node:
    image: ${s.image}
    env:
${Object.entries(allEnv(s)).map(([k, v]) => `      - ${q(`${k}=${v}`)}`).join("\n")}
    # Akash requires one exposed port. It serves /healthz, /readyz and /metrics; requests never come in this way.
    expose:
      - port: ${HEALTH_PORT}
        as: 80
        to:
          - global: true
profiles:
  compute:
    node:
      resources:
        cpu:
          units: 8
        memory:
          size: 32Gi
        storage:
          - size: ${s.diskGb}Gi
        gpu:
          units: ${s.gpus}
          attributes:
            vendor:
              nvidia:
                - model: ${gpuName(s, "akash")}${s.gpu.id === "a100-80gb" ? "\n                  ram: 80Gi" : ""}
  placement:
    akash:
      pricing:
        node:
          denom: uact
          amount: ${Math.ceil((ceiling(s) * 1e6) / BLOCKS_PER_HOUR)}
deployment:
  node:
    akash:
      profile: node
      count: 1
`;
}

const auth = (c: Ctx) => {
  const key = credential(c, akash);
  return { key, headers: { "x-api-key": key } };
};

export const akash: CloudProvider = {
  id: "akash",
  label: "Akash",
  auth: { env: "AKASH_API_KEY", how: "https://console.akash.network, API keys" },
  multiGpu: false,
  plan: (s): Plan => ({ what: `POST ${BASE}/deployments, then a lease with the cheapest bid`, file: "akash.sdl.yaml", body: redact(sdl(s), Object.values(s.secrets)) }),
  async quote(c, s) {
    credential(c, akash);
    return { usdPerHour: ceiling(s), detail: `at most; providers bid after the deployment is posted and the cheapest bid wins${listPrice("akash", s.gpu.id) ? ` (median $${listPrice("akash", s.gpu.id)})` : ""}` };
  },
  async up(c, s) {
    const { key, headers } = auth(c);
    const secrets = Object.values(s.secrets);
    const made = await api<{ data: { dseq: string } }>(c, "Akash", key, "POST", `${BASE}/deployments`, { headers, body: { data: { sdl: sdl(s), name: s.name, secretEnv: Object.keys(s.secrets) } }, secrets });
    const dseq = made.data.dseq;
    try {
      let best: Bid["bid"] | undefined;
      for (let i = 0; i < 12 && !best; i++) {
        await c.sleep(5_000);
        const { data } = await api<{ data: Bid[] }>(c, "Akash", key, "GET", `${BASE}/bids?dseq=${dseq}`, { headers });
        best = data.map((b) => b.bid).filter((b) => b.state === "open" && b.price.denom === "uact" && usdPerHour(Number(b.price.amount)) <= ceiling(s)).sort((a, b) => Number(a.price.amount) - Number(b.price.amount))[0];
      }
      if (!best) throw new Error(`no provider offered ${s.gpu.label} at $${ceiling(s).toFixed(2)} an hour or less within a minute; raise --max-price or try another --gpu`);
      const { gseq, oseq, provider } = best.id;
      await api(c, "Akash", key, "POST", `${BASE}/leases`, { headers, body: { leases: [{ dseq, gseq, oseq, provider }] } });
      return { id: dseq, detail: `provider ${provider}`, usdPerHour: usdPerHour(Number(best.price.amount)) };
    } catch (e) {
      // An open deployment holds a deposit, so close it before giving up.
      await akash.down(c, dseq, {}).then(
        () => c.log(`closed Akash deployment ${dseq}`),
        () => c.log(`could not close Akash deployment ${dseq}: close it at https://console.akash.network, it holds a deposit`),
      );
      throw e;
    }
  },
  async status(c, id) {
    const { key, headers } = auth(c);
    try {
      const r = await api<{ data: { deployment: { state: string } } }>(c, "Akash", key, "GET", `${BASE}/deployments/${encodeURIComponent(id)}`, { headers });
      return { state: r.data.deployment.state, running: r.data.deployment.state === "active" };
    } catch (e) {
      if (gone(e)) return { state: "deleted", running: false };
      throw e;
    }
  },
  async down(c, id) {
    const { key, headers } = auth(c);
    await api(c, "Akash", key, "DELETE", `${BASE}/deployments/${encodeURIComponent(id)}`, { headers }).catch((e) => {
      if (!gone(e)) throw e;
    });
  },
};
