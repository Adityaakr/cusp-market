"use client";

/**
 * Provider leaderboard (/app/providers, market research S7). Every column says where its number comes from:
 * the program, the CUSP attestor, or the provider's own word. Rows open the provider's trust page.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import type { Provider } from "@/lib/cusp";
import { num, pct, usd } from "@/lib/cusp/format";
import { cuspScore } from "@/lib/cusp/math";
import { spotChecksApply } from "@/lib/cusp/models";
import { displayScore, trustProfile } from "@/lib/cusp/trust";
import { useCusp, useCuspQuery, useSigner } from "../cusp";
import { Note, PageHeader, Panel, Skeleton, Stat, StatGrid, cx, ui } from "../ui";
import pages from "../pages.module.css";
import { SourceLegend, SourceTag } from "./Source";
import styles from "./Providers.module.css";

/**
 * The local demo's Score: the same formula the program computes, over the simulated record. Real models get no
 * output check yet, so their spot-check component is the neutral 50% the program uses when no checks ran.
 */
export function localScore(p: Provider): number {
  const r = p.record;
  const verified = spotChecksApply(p.models);
  return cuspScore({
    deliveredShare: r.deliveredShare,
    uptime: r.uptime,
    spotChecksRun: verified ? r.spotChecksRun : 0,
    spotChecksPassed: verified ? r.spotChecksPassed : 0,
    latencyMs: r.latencyP50Ms,
  });
}

/** The four parts of the Score, in points out of their weight, from the same record and rules as the formula. */
export type ScorePart = { key: "delivered" | "uptime" | "spot" | "latency"; label: string; weight: number; points: number; basis: string };

export function scoreParts(p: Provider): ScorePart[] {
  const r = p.record;
  const verified = spotChecksApply(p.models);
  const spotRun = verified ? r.spotChecksRun : 0;
  const spot = spotRun > 0 ? r.spotChecksPassed / spotRun : 0.5;
  const lat = r.latencyP50Ms;
  const latency = lat <= 500 ? 1 : lat >= 5000 ? 0 : 1 - (lat - 500) / 4500;
  return [
    { key: "delivered", label: "Delivered", weight: 50, points: 50 * r.deliveredShare, basis: `${pct(r.deliveredShare)} of sold tokens` },
    { key: "uptime", label: "Uptime", weight: 20, points: 20 * r.uptime, basis: `${pct(r.uptime)} of probes` },
    {
      key: "spot",
      label: "Spot checks",
      weight: 20,
      points: 20 * spot,
      basis: spotRun > 0 ? `${r.spotChecksPassed} of ${spotRun} passed` : verified ? "none run, neutral 50%" : "not verified, neutral 50%",
    },
    { key: "latency", label: "Latency", weight: 10, points: 10 * latency, basis: `${num(lat)} ms p50` },
  ];
}

/** The Score as four stacked parts; each part's width is its points out of 100. */
export function ScoreBar({ parts }: { parts: ScorePart[] }) {
  return (
    <span className={styles.scoreBar} role="img" aria-label={parts.map((x) => `${x.label} ${x.points.toFixed(1)} of ${x.weight}`).join(", ")}>
      {parts.map((x) => (
        <i key={x.key} className={styles[`part_${x.key}`]} style={{ width: `${x.points}%` }} />
      ))}
    </span>
  );
}

export function ScoreFormula() {
  return (
    <p className={styles.formula}>
      <span className={styles.formulaLead}>Score</span>
      <span>=</span>
      <span className={styles.formulaTerm}>
        <i className={styles.part_delivered} />
        50 delivered
      </span>
      <span>+</span>
      <span className={styles.formulaTerm}>
        <i className={styles.part_uptime} />
        20 uptime
      </span>
      <span>+</span>
      <span className={styles.formulaTerm}>
        <i className={styles.part_spot} />
        20 spot checks
      </span>
      <span>+</span>
      <span className={styles.formulaTerm}>
        <i className={styles.part_latency} />
        10 latency
      </span>
    </p>
  );
}

export function ProvidersView() {
  const { client } = useCusp();
  const providers = useCuspQuery((c) => c.listProviders(), []);
  const signer = useSigner();
  const router = useRouter();
  const mode = client?.mode ?? "local";
  const all = providers.data ?? [];
  const ranked = all
    .map((p) => ({ p, score: displayScore(p, localScore(p)), trust: trustProfile(p, mode) }))
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const checkable = all.filter((p) => spotChecksApply(p.models));
  const checks = checkable.reduce((s, p) => s + p.record.spotChecksRun, 0);
  const passed = checkable.reduce((s, p) => s + p.record.spotChecksPassed, 0);
  const slashes = all.reduce((s, p) => s + p.record.slashEvents.length, 0);
  const bonds = all.reduce((s, p) => s + p.bond, 0);

  return (
    <>
      <PageHeader
        eyebrow="providers"
        title="Decide who to trust with your money"
        description="Every provider's public record, split into what CUSP has evidence for and what the provider only declares. Bonds and deliveries are counted by the program; uptime, latency and spot checks are measured by the CUSP attestor; everything else is self-reported until a check exists for it."
      />
      <StatGrid cols={4}>
        <Stat label="Providers" value={all.length} format={(n) => Math.round(n).toString()} hint={mode === "chain" ? "registered on this network" : "fictional, in this browser"} />
        <Stat label="Bonds posted" value={bonds} format={usd} hint="USDC that pays buyers on a miss" />
        {checks ? (
          <Stat label="Spot checks passed" value={pct(passed / checks)} hint={`${num(passed)} of ${num(checks)}, stub models only`} />
        ) : (
          <Stat label="Spot checks" value="not verified" hint="real models get no output check yet" />
        )}
        <Stat label="Missed deliveries" value={slashes} format={(n) => Math.round(n).toString()} hint="settled with refund and bond penalty" />
      </StatGrid>

      <div className={pages.section}>
        <div>
          <Panel
            title="Leaderboard"
            subtitle="The formula the CUSP program computes. Latency scores full marks at 500 ms or less and zero at 5 s. Real models get no output check yet, so their spot-check part counts as a neutral 50%."
            flush
          >
            <div className={styles.legendRow}>
              <ScoreFormula />
              <SourceLegend />
            </div>
            {!providers.data ? (
              <div style={{ padding: 24 }}>
                <Skeleton h={240} />
              </div>
            ) : all.length === 0 ? (
              <div style={{ padding: 24 }}>
                <Note>No provider has registered on this network yet.</Note>
              </div>
            ) : (
              <div className={ui.tableWrap}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th className={styles.wide}>#</th>
                      <th>Provider</th>
                      <th className={styles.scoreHead}>
                        Score <SourceTag source="program" dot />
                      </th>
                      <th className={cx(ui.num, styles.wide)}>
                        Delivered <SourceTag source="program" dot />
                      </th>
                      <th className={cx(ui.num, styles.wide)}>
                        Bond <SourceTag source="program" dot />
                      </th>
                      <th className={cx(ui.num, styles.wide)}>
                        Uptime <SourceTag source="attestor" dot />
                      </th>
                      <th className={cx(ui.num, styles.wide)}>
                        Spot checks <SourceTag source="attestor" dot />
                      </th>
                      <th className={styles.wide}>
                        Declared <SourceTag source="provider" dot />
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {ranked.map(({ p, score, trust }, i) => {
                      const mine = p.owner === signer?.publicKey;
                      const fact = (k: string) => trust.verified.find((f) => f.key === k)!;
                      const href = `/app/providers/${p.id}`;
                      return (
                        <tr key={p.id} className={ui.rowLink} onClick={() => router.push(href)}>
                          <td className={cx(ui.mono, styles.rank, styles.wide)}>{i + 1}</td>
                          <td>
                            <div className={ui.cellStack}>
                              <Link href={href} className={ui.strong} onClick={(e) => e.stopPropagation()}>
                                {p.name}
                              </Link>{" "}
                              {mine ? (
                                <Badge variant="tag" tone="blue" mono>
                                  you
                                </Badge>
                              ) : null}
                              <span className={ui.cellSub}>{p.models.join(" · ") || "no blocks listed"}</span>
                            </div>
                          </td>
                          <td>
                            {score == null ? (
                              <span className={ui.muted}>unrated</span>
                            ) : (
                              <div className={styles.scoreCell}>
                                <span className={styles.scoreNum}>{score.toFixed(1)}</span>
                                <ScoreBar parts={scoreParts(p)} />
                              </div>
                            )}
                          </td>
                          <td className={cx(ui.num, styles.wide)}>{fact("delivered").hasData ? pct(p.record.deliveredShare) : <span className={ui.muted}>none owed</span>}</td>
                          <td className={cx(ui.num, styles.wide)}>{usd(p.bond)}</td>
                          <td className={cx(ui.num, styles.wide)}>{fact("uptime").hasData ? pct(p.record.uptime) : <span className={ui.muted}>no probes</span>}</td>
                          <td className={cx(ui.num, styles.wide)}>
                            {!spotChecksApply(p.models) ? (
                              <span className={ui.muted} title="Real models get no output check until statistical verification ships; this part of the Score counts as a neutral 50%.">
                                not verified
                              </span>
                            ) : p.record.spotChecksRun ? (
                              `${p.record.spotChecksPassed}/${p.record.spotChecksRun}`
                            ) : (
                              <span className={ui.muted}>none run</span>
                            )}
                          </td>
                          <td className={styles.wide}>
                            <span className={ui.cellSub}>{p.attestation ? "TEE" : "—"}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
