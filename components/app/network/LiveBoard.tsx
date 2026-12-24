"use client";

/**
 * The live board: every routable endpoint on the network as a results sheet, ranked by time to first token, with
 * each time drawn on one shared millisecond scale so the gaps read at a glance. Price, speed, tier and score sit
 * beside it; the leader's time carries the finish line.
 */
import Link from "next/link";
import { useMemo, useState } from "react";
import type { ApiEndpoint } from "@/lib/cusp/api-types";
import { addr, perM, tps } from "@/lib/cusp/format";
import { useQuery } from "../api";
import { Empty, ErrorNote, MiniLink, Panel, Segmented, Skeleton, SourceTag, TierTag, cx, ui } from "../ui";
import styles from "./LiveBoard.module.css";

type Rank = "ttft" | "price" | "speed";

const priceOf = (e: ApiEndpoint) => (e.pricing ? Number(e.pricing.prompt) + Number(e.pricing.completion) : Number.POSITIVE_INFINITY);

export function LiveBoard({ limit = 8 }: { limit?: number }) {
  const [rank, setRank] = useState<Rank>("ttft");
  const board = useQuery(
    async (a) => {
      const models = await a.models();
      const withEndpoints = models.data.filter((m) => m.cusp.endpoints > 0 && !m.cusp.auto);
      const lists = await Promise.all(withEndpoints.map((m) => a.endpoints(m.id)));
      return { data: lists.flatMap((l) => l.data.data).filter((e) => e.routable), source: models.source };
    },
    [],
    { refreshMs: 30_000 },
  );

  const rows = useMemo(() => {
    const all = [...(board.data ?? [])];
    const t = (e: ApiEndpoint) => e.ttft_p50_ms ?? Number.POSITIVE_INFINITY;
    if (rank === "ttft") all.sort((a, b) => t(a) - t(b) || b.score_bps - a.score_bps);
    if (rank === "price") all.sort((a, b) => priceOf(a) - priceOf(b) || t(a) - t(b));
    if (rank === "speed") all.sort((a, b) => (b.tps_p50 ?? 0) - (a.tps_p50 ?? 0) || t(a) - t(b));
    return all.slice(0, limit);
  }, [board.data, rank, limit]);

  const slowest = Math.max(1, ...rows.map((r) => r.ttft_p50_ms ?? 0));
  const scale = Math.ceil((slowest * 1.15) / 100) * 100;
  const fastest = rows.reduce<number | null>((m, r) => (r.ttft_p50_ms == null ? m : m == null ? r.ttft_p50_ms : Math.min(m, r.ttft_p50_ms)), null);

  return (
    <Panel
      title="Live board"
      subtitle="Every routable endpoint right now. Times are the median first token the gateway measured."
      actions={
        <span className={styles.actions}>
          <Segmented
            label="Rank the board by"
            value={rank}
            onChange={setRank}
            options={[
              { value: "ttft", label: "First token" },
              { value: "price", label: "Price" },
              { value: "speed", label: "Speed" },
            ]}
          />
          <SourceTag source={board.source} />
        </span>
      }
      flush
    >
      {board.error ? (
        <div className={styles.pad}>
          <ErrorNote error={board.error} onRetry={board.reload} />
        </div>
      ) : !board.data ? (
        <div className={styles.pad}>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} h={34} />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <div className={styles.pad}>
          <Empty title="No endpoint is routable right now" action={<MiniLink href="/app/provider">Run a node</MiniLink>}>
            Providers come and go. When a node connects with a model, it appears here within a minute.
          </Empty>
        </div>
      ) : (
        <div className={ui.tableWrap}>
          <table className={cx(ui.table, styles.board)}>
            <thead>
              <tr>
                <th>Pl.</th>
                <th>Model and provider</th>
                <th style={{ width: "34%" }}>First token</th>
                <th className={cx(ui.num, styles.wide)}>Speed</th>
                <th className={cx(ui.num, styles.wide)}>In / out per 1M</th>
                <th className={styles.wide}>Tier</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e, i) => {
                const t = e.ttft_p50_ms;
                const lead = rank === "ttft" && i === 0;
                return (
                  <tr key={`${e.node}-${e.model}`}>
                    <td>
                      <span className={cx(ui.place, lead && ui.placeFirst)}>{i + 1}</span>
                    </td>
                    <td>
                      <Link className={ui.rowLink} href={`/app/models/${e.model}`}>
                        <span className={ui.cellStack}>
                          <span>{e.model}</span>
                          <span className={ui.cellSub}>
                            {e.name}<span className={ui.vrule} aria-hidden="true" /><span className={ui.mono}>{addr(e.provider, 4)}</span>
                          </span>
                        </span>
                      </Link>
                    </td>
                    <td>
                      {t == null ? (
                        <span className={ui.muted}>not measured yet</span>
                      ) : (
                        <span className={styles.lane} aria-label={`${Math.round(t)} ms`}>
                          <span className={styles.track}>
                            <span className={cx(styles.streak, lead && styles.streakLead)} style={{ width: `${Math.min(1, Math.max(0, t / (scale || 1))) * 100}%` }} />
                          </span>
                          <span className={styles.time}>
                            {Math.round(t)} ms
                            {fastest != null && t > fastest ? <span className={styles.gap}> +{Math.round(t - fastest)}</span> : null}
                          </span>
                        </span>
                      )}
                    </td>
                    <td className={cx(ui.num, ui.mono, styles.wide)}>{tps(e.tps_p50)}</td>
                    <td className={cx(ui.num, ui.mono, styles.wide)}>{e.pricing ? `${perM(e.pricing.prompt)} / ${perM(e.pricing.completion)}` : "—"}</td>
                    <td className={styles.wide}>
                      <TierTag tier={e.tier} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
