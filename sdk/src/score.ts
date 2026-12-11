import { BPS } from "./constants";

/** On-chain inputs behind a provider's CUSP Score. */
export interface ScoreInputs {
  tokensDelivered: bigint;
  tokensMissed: bigint;
  probesOk: bigint;
  probesTotal: bigint;
  spotChecksPassed: number;
  spotChecksFailed: number;
  latencyMsSum: bigint;
  latencySamples: bigint;
}

export interface ScoreBreakdown {
  /** Total in basis points, identical to the on-chain `score_bps`. */
  scoreBps: number;
  /** 0 to 100 with one decimal, for display. */
  score: number;
  /** True once any component has observations. */
  rated: boolean;
  components: {
    delivery: { bps: number; weight: 0.5; observed: boolean };
    uptime: { bps: number; weight: 0.2; observed: boolean };
    spotChecks: { bps: number; weight: 0.2; observed: boolean };
    latency: { bps: number; weight: 0.1; observed: boolean; avgMs: number | null };
  };
}

function ratio(num: bigint, den: bigint): number {
  if (den === 0n) return BPS / 2;
  const r = Number((num * BigInt(BPS)) / den);
  return Math.min(r, BPS);
}

function latencyBps(sum: bigint, samples: bigint): number {
  if (samples === 0n) return BPS / 2;
  const avg = sum / samples;
  if (avg <= 500n) return BPS;
  if (avg >= 5_000n) return 0;
  return BPS - Number(((avg - 500n) * BigInt(BPS)) / 4_500n);
}

/** The CUSP Score formula, mirrored from `protocol/programs/cusp/src/math.rs`: 50% delivered share of called tokens,
 * 20% uptime, 20% spot checks passed, 10% latency (full marks at or under 500 ms average, zero at 5 s). Components
 * with no observations count as 50%. */
export function scoreBreakdown(i: ScoreInputs): ScoreBreakdown {
  const delivery = ratio(i.tokensDelivered, i.tokensDelivered + i.tokensMissed);
  const uptime = ratio(i.probesOk, i.probesTotal);
  const checks = BigInt(i.spotChecksPassed + i.spotChecksFailed);
  const spot = ratio(BigInt(i.spotChecksPassed), checks);
  const latency = latencyBps(i.latencyMsSum, i.latencySamples);
  const scoreBps = Math.floor((delivery * 5_000 + uptime * 2_000 + spot * 2_000 + latency * 1_000) / BPS);
  const observed = {
    delivery: i.tokensDelivered + i.tokensMissed > 0n,
    uptime: i.probesTotal > 0n,
    spot: checks > 0n,
    latency: i.latencySamples > 0n,
  };
  return {
    scoreBps,
    score: Math.round(scoreBps / 10) / 10,
    rated: Object.values(observed).some(Boolean),
    components: {
      delivery: { bps: delivery, weight: 0.5, observed: observed.delivery },
      uptime: { bps: uptime, weight: 0.2, observed: observed.uptime },
      spotChecks: { bps: spot, weight: 0.2, observed: observed.spot },
      latency: { bps: latency, weight: 0.1, observed: observed.latency, avgMs: observed.latency ? Number(i.latencyMsSum / i.latencySamples) : null },
    },
  };
}
