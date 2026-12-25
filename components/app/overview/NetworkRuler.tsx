"use client";

/**
 * The speed figures on a millisecond ruler (GET /v1/network/stats): the finish line is the fastest route's median time
 * to first token, the same value the home page shows, and the whole network's median is marked beside it.
 */
import { speedFigure } from "@/lib/cusp/speed";
import { useQuery } from "../api";
import { Skeleton, TimingRuler } from "../ui";

export function NetworkRuler() {
  const st = useQuery((a) => a.networkStats(), [], { refreshMs: 30_000 });
  if (st.error) return null;
  if (!st.data) return <Skeleton h={74} />;
  const f = st.source === "sample" ? null : speedFigure({ network: st.data.ttft, fastest_route: st.data.fastest_route });
  if (!f) {
    return <p style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--ink-3)" }}>The gateway has not reported a median first token yet.</p>;
  }
  const network = f.route ? st.data.ttft?.p50_ms : null;
  return (
    <TimingRuler
      label={`${f.title}, ${f.window}`}
      marks={[{ at: f.ms, label: f.route ? "fastest route" : "whole network", finish: true, slow: f.slow }, ...(network != null ? [{ at: network, label: "whole network" }] : [])]}
      caption={f.detail}
    />
  );
}
