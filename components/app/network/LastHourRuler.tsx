"use client";

/** The last hour on a millisecond ruler: the finish line sits at the live median time to first token (an older gateway's average, labelled). */
import { num } from "@/lib/cusp/format";
import { SLOW_FIRST_TOKEN_MS } from "@/lib/cusp/speed";
import { useQuery } from "../api";
import { Skeleton, TimingRuler } from "../ui";

export function LastHourRuler() {
  const st = useQuery((a) => a.status(), [], { refreshMs: 30_000 });
  const lh = st.data?.last_hour;
  if (st.error) return null;
  if (!st.data) return <Skeleton h={74} />;
  const p50 = lh?.ttft_p50_ms ?? null;
  const at = p50 ?? lh?.ttft_ms ?? null;
  const word = p50 != null ? "median" : "average";
  if (!lh || !at) {
    return <p style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--ink-3)" }}>The gateway has not reported timings in the last hour.</p>;
  }
  return (
    <TimingRuler
      label={`${p50 != null ? "Median" : "Average"} time to first token, last hour`}
      marks={[{ at, label: p50 != null ? "first token p50" : "first token avg.", finish: true, slow: at > SLOW_FIRST_TOKEN_MS }]}
      caption={`Last hour${st.source === "sample" ? " (sample data)" : " on the live network"}: ${num(lh.n)} ${lh.n === 1 ? "request" : "requests"}, ${num(lh.ok)} answered, ${word} first token ${Math.round(at)} ms.`}
    />
  );
}
