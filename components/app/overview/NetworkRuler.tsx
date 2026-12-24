"use client";

/**
 * The network's median time to first token on a millisecond ruler: answered requests over the last 24 hours, or all
 * time when that is empty (GET /v1/network/stats), the same value the home page shows.
 */
import { num } from "@/lib/cusp/format";
import { useQuery } from "../api";
import { Skeleton, TimingRuler } from "../ui";

export function NetworkRuler() {
  const st = useQuery((a) => a.networkStats(), [], { refreshMs: 30_000 });
  const t = st.data?.ttft;
  if (st.error) return null;
  if (!st.data) return <Skeleton h={74} />;
  if (st.source === "sample" || !t || t.p50_ms == null) {
    return <p style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--ink-3)" }}>The gateway has not reported a median first token yet.</p>;
  }
  const window = t.window === "all" ? "all time" : "last 24 hours";
  return (
    <TimingRuler
      label={`Median time to first token, ${window}`}
      marks={[{ at: t.p50_ms, label: "first token p50", finish: true }]}
      caption={`Live network, ${window}: median first token ${num(t.p50_ms)} ms over ${num(t.n)} answered ${t.n === 1 ? "request" : "requests"}.`}
    />
  );
}
