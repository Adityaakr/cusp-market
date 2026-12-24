"use client";

/** The last hour on a millisecond ruler: the finish line sits at the live median time to first token. */
import { num } from "@/lib/cusp/format";
import { useQuery } from "../api";
import { Skeleton, TimingRuler } from "../ui";

export function LastHourRuler() {
  const st = useQuery((a) => a.status(), [], { refreshMs: 30_000 });
  const lh = st.data?.last_hour;
  if (st.error) return null;
  if (!st.data) return <Skeleton h={74} />;
  if (!lh?.ttft_ms) {
    return <p style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--ink-3)" }}>The gateway has not reported timings in the last hour.</p>;
  }
  return (
    <TimingRuler
      label="Median time to first token, last hour"
      marks={[{ at: lh.ttft_ms, label: "first token p50", finish: true }]}
      caption={`Last hour${st.source === "sample" ? " (sample data)" : " on the live network"}: ${num(lh.n)} ${lh.n === 1 ? "request" : "requests"}, ${num(lh.ok)} answered, median first token ${Math.round(lh.ttft_ms)} ms.`}
    />
  );
}
