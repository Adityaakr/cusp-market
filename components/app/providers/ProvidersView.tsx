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
import { Meter, Note, PageHeader, Panel, Rise, Skeleton, Stat, StatGrid, cx, ui } from "../ui";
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
        <Stat i={0} label="Providers" value={all.length} format={(n) => Math.round(n).toString()} hint={mode === "chain" ? "registered on this network" : "fictional, in this browser"} />
        <Stat i={1} label="Bonds posted" value={bonds} format={usd} hint="USDC that pays buyers on a miss" />
        {checks ? (
          <Stat i={2} label="Spot checks passed" value={pct(passed / checks)} hint={`${num(passed)} of ${num(checks)}, stub models only`} />
        ) : (
          <Stat i={2} label="Spot checks" value="not verified" hint="real models get no output check yet" />
        )}
        <Stat i={3} label="Missed deliveries" value={slashes} format={(n) => Math.round(n).toString()} hint="settled with refund and bond penalty" />
      </StatGrid>

      <div className={pages.section}>
        <Rise>
          <Panel
            title="Leaderboard"
            subtitle="Score = 50% share of sold tokens delivered + 20% uptime + 20% spot checks passed + 10% latency (full marks at 500 ms or less, zero at 5 s), the formula the CUSP program computes. Real models get no output check yet: their spot-check part is not verified and counts as a neutral 50%. A provider stays unrated until the program has enough record to score."
            flush
          >
            <div className={styles.legendRow}>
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
                      <th>#</th>
                      <th>Provider</th>
                      <th style={{ minWidth: 160 }}>
                        Score <SourceTag source="program" dot />
                      </th>
                      <th className={ui.num}>
                        Delivered <SourceTag source="program" dot />
                      </th>
                      <th className={ui.num}>
                        Bond <SourceTag source="program" dot />
                      </th>
                      <th className={ui.num}>
                        Uptime <SourceTag source="attestor" dot />
                      </th>
                      <th className={ui.num}>
                        Spot checks <SourceTag source="attestor" dot />
                      </th>
                      <th>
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
                          <td className={cx(ui.mono, styles.rank)}>{i + 1}</td>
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
                                <Meter value={score} max={100} tone={score > 95 ? "green" : score > 90 ? "blue" : "red"} label="Score" />
                              </div>
                            )}
                          </td>
                          <td className={ui.num}>{fact("delivered").hasData ? pct(p.record.deliveredShare) : <span className={ui.muted}>none owed</span>}</td>
                          <td className={ui.num}>{usd(p.bond)}</td>
                          <td className={ui.num}>{fact("uptime").hasData ? pct(p.record.uptime) : <span className={ui.muted}>no probes</span>}</td>
                          <td className={ui.num}>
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
                          <td>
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
        </Rise>
      </div>
    </>
  );
}
