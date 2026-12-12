/**
 * The provider trust page's facts, split into what CUSP can show evidence for and what the provider only declares.
 *
 * Every fact names its source:
 * - `program`: the CUSP program enforces or counts it from money it moved (bond vault, settled vouchers, slashes).
 * - `attestor`: the configured attestor key measured it and wrote it on chain with a hash of its raw log
 *   (`attest_provider`, `report_miss`). Today that is one key; the verification tiers (T1 to T3) and the
 *   attestor set are decided later (K13), and plug in through `source` and `basis`.
 * - `provider`: the provider declares it. Nothing in CUSP checks it yet.
 * - `registry`: CUSP's own record on the Solana Agent Registry (8004 on Solana): the agent's owner and wallet checked
 *   against the provider's CUSP account, and feedback CUSP's attestor key wrote there (`agent-registry.ts`).
 * - `open`: the 8004 registry's open reputation (ATOM, other reviewers). On chain, but anyone can write it.
 *
 * Pure functions, no React: the trust page renders them and `trust.test.mts` checks them.
 */
import { agentRegistryFacts } from "./agent-registry";
import { pct, tokens, usd } from "./format";
import { spotChecksApply } from "./models";
import type { CuspMode, Provider } from "./types";

export type FactSource = "program" | "attestor" | "provider" | "registry" | "open";

export type TrustFact = {
  key: string;
  label: string;
  /** Display value; "No data yet" when nothing has been measured. */
  value: string;
  /** How the value is established, in one line. */
  basis: string;
  source: FactSource;
  hasData: boolean;
};

export type TrustProfile = {
  verified: TrustFact[];
  selfReported: TrustFact[];
  /** Open reputation from the 8004 registry; empty when the provider has no 8004 record. */
  open: TrustFact[];
};

export const SOURCE_LABEL: Record<FactSource, string> = {
  program: "On chain · program",
  attestor: "Measured · CUSP attestor",
  provider: "Self-reported",
  registry: "On chain · 8004, CUSP-attested",
  open: "On chain · 8004, open reviews",
};

const NO_DATA = "No data yet";

const fmtMs = (n: number) => `${Math.round(n).toLocaleString("en-US")} ms`;

/** Builds the Verified and Self-reported lists for one provider. */
export function trustProfile(p: Provider, mode: CuspMode): TrustProfile {
  const r = p.record;
  const simulated = mode === "local";
  // Chain mode carries evidence counters; the local demo's numbers are simulated and always present.
  const owed = r.tokensOwed ?? null;
  const probes = r.probesRun ?? null;
  const samples = r.latencySamples ?? null;
  const hasDelivery = owed == null ? true : owed > 0;
  const hasProbes = probes == null ? true : probes > 0;
  const hasLatency = samples == null ? true : samples > 0;
  const meanMax = r.latencyStat === "mean-max";
  const free = Math.max(0, p.bond - p.bondLocked);
  const sim = simulated ? " Simulated in this browser." : "";

  const verified: TrustFact[] = [
    {
      key: "bond",
      label: "Bond",
      value: `${usd(p.bond)} posted · ${usd(p.bondLocked)} locked · ${usd(free)} free`,
      basis: `USDC held in the provider's bond vault. The program locks part of it against each live block and pays buyers from it on a miss.${sim}`,
      source: "program",
      hasData: true,
    },
    {
      key: "delivered",
      label: "Delivered",
      value: hasDelivery ? `${pct(r.deliveredShare)}${owed ? ` of ${tokens(owed)} owed` : ""}` : NO_DATA,
      basis: `Tokens paid for by buyer-signed vouchers that settled on chain, against tokens delivered plus misses the attestor reported.${sim}`,
      source: "program",
      hasData: hasDelivery,
    },
    {
      key: "slashes",
      label: "Missed deliveries",
      value: r.slashEvents.length === 0 ? "None settled" : `${r.slashEvents.length} settled with a refund and a bond penalty`,
      basis: `Each settled miss refunded buyers from escrow and paid a penalty from the bond.${sim}`,
      source: "program",
      hasData: true,
    },
    {
      key: "since",
      label: "Record starts",
      value: new Date(r.loggingSince).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }),
      basis: `The first day of the provider's public record, on chain the day it registered. It cannot be backdated.${sim}`,
      source: "program",
      hasData: true,
    },
    {
      key: "uptime",
      label: "Uptime",
      value: hasProbes ? `${pct(r.uptime)}${probes ? ` of ${probes.toLocaleString("en-US")} probes` : ""}` : NO_DATA,
      basis: `Health probes the attestor sent to the endpoint.${sim}`,
      source: "attestor",
      hasData: hasProbes,
    },
    {
      key: "latency",
      label: meanMax ? "Latency, mean / max" : "Latency, p50 / p95",
      value: hasLatency ? `${fmtMs(r.latencyP50Ms)} / ${fmtMs(r.latencyP95Ms)}` : NO_DATA,
      basis: `Time to first token on the attestor's own requests${samples ? `, ${samples.toLocaleString("en-US")} samples` : ""}.${sim}`,
      source: "attestor",
      hasData: hasLatency,
    },
    spotChecksApply(p.models)
      ? {
          key: "spot",
          label: "Spot checks",
          value: r.spotChecksRun > 0 ? `${r.spotChecksPassed} of ${r.spotChecksRun} passed` : NO_DATA,
          basis: `Sampled responses compared with reference outputs for the declared model. A check cannot prove which weights served every request.${sim}`,
          source: "attestor",
          hasData: r.spotChecksRun > 0,
        }
      : {
          key: "spot",
          label: "Spot checks",
          value: "Not verified",
          basis: "Real models get no output check until statistical verification ships; this part of the Score counts as a neutral 50%.",
          source: "attestor",
          hasData: false,
        },
  ];

  const selfReported: TrustFact[] = [
    {
      key: "models",
      label: "Models served",
      value: p.models.length ? p.models.join(" · ") : "None listed yet",
      basis: "The models the provider has listed blocks for. Spot checks test the claim; they do not prove it.",
      source: "provider",
      hasData: p.models.length > 0,
    },
    {
      key: "endpoint",
      label: "Endpoint",
      value: p.endpoint,
      basis: "Registered by the provider. The attestor probes it, but who runs it is not checked.",
      source: "provider",
      hasData: true,
    },
    {
      key: "tee",
      label: "Hardware attestation (TEE)",
      value: p.attestation ? "Declared" : "Not declared",
      basis: "CUSP does not verify attestation quotes yet, so a declared TEE is the provider's word.",
      source: "provider",
      hasData: p.attestation,
    },
    {
      key: "precision",
      label: "Precision and quantization",
      value: "Not declared",
      basis: "No precision field exists yet. Providers will declare it with the model feed, and checks will test it.",
      source: "provider",
      hasData: false,
    },
    {
      key: "retention",
      label: "Data retention and region",
      value: "Not declared",
      basis: "No retention or region field exists yet. When one does, it stays labelled as declared until checked.",
      source: "provider",
      hasData: false,
    },
  ];

  if (!p.agentRegistry) return { verified, selfReported, open: [] };
  const reg = agentRegistryFacts(p.agentRegistry, p);
  return { verified: [...verified, ...reg.verified], selfReported: [...selfReported, ...reg.selfReported], open: reg.open };
}

/** The Score to show: the program's when it computes one (chain), otherwise the local formula's value. */
export function displayScore(p: Provider, localScore: number): number | null {
  if (p.score === undefined) return localScore;
  return p.score;
}
