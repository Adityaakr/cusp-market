"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { Fragment, useEffect, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import type { Block, Provider } from "@/lib/cusp";
import { dateTime, month, num, pct, tokens, usd, usdCompact } from "@/lib/cusp/format";
import { cuspScore } from "@/lib/cusp/math";
import { modelInfo, spotChecksApply } from "@/lib/cusp/models";
import { useCuspQuery, useSigner } from "../cusp";
import { Meter, PageHeader, Panel, Rise, Skeleton, Stat, StatGrid, cx, ui } from "../ui";
import pages from "../pages.module.css";
import styles from "./Score.module.css";

function score(p: Provider): number {
  const r = p.record;
  // Real models get no output check yet: their spot-check component is the neutral 50% the program uses when no
  // checks ran, whatever a simulated record says.
  const verified = spotChecksApply(p.models);
  return cuspScore({
    deliveredShare: r.deliveredShare,
    uptime: r.uptime,
    spotChecksRun: verified ? r.spotChecksRun : 0,
    spotChecksPassed: verified ? r.spotChecksPassed : 0,
    latencyMs: r.latencyP50Ms,
  });
}

export function ScoreView() {
  const providers = useCuspQuery((c) => c.listProviders(), []);
  const blocks = useCuspQuery((c) => c.listBlocks(), []);
  const signer = useSigner();
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id) setOpen(id);
  }, []);
  const ranked = (providers.data ?? []).map((p) => ({ p, score: score(p) })).sort((a, b) => b.score - a.score);
  const all = providers.data ?? [];
  const checkable = all.filter((p) => spotChecksApply(p.models));
  const checks = checkable.reduce((s, p) => s + p.record.spotChecksRun, 0);
  const passed = checkable.reduce((s, p) => s + p.record.spotChecksPassed, 0);
  const slashes = all.reduce((s, p) => s + p.record.slashEvents.length, 0);
  const settled = (blocks.data ?? []).filter((b) => b.status === "settled");
  const owed = settled.reduce((s, b) => s + b.sold, 0);
  const delivered = settled.reduce((s, b) => s + b.delivered, 0);

  return (
    <>
      <PageHeader
        eyebrow="cusp score"
        title="A delivery record that cannot be backdated"
        description="Every provider's public record: share of sold tokens delivered, uptime, latency and, where a model's output can be checked, spot-check pass rate, plus every slashing. Logging starts before a provider can trade."
      />
      <StatGrid cols={4}>
        <Stat i={0} label="Providers" value={all.length} format={(n) => Math.round(n).toString()} hint={`${all.filter((p) => p.attestation).length} offer attestation`} />
        <Stat i={1} label="Delivered, settled" value={owed ? delivered / owed : 1} format={(n) => pct(n)} hint={`${tokens(delivered)} of ${tokens(owed)}`} />
        {checks > 0 ? (
          <Stat i={2} label="Spot checks passed" value={passed / checks} format={(n) => pct(n)} hint={`${num(passed)} of ${num(checks)}, stub models only`} />
        ) : (
          <Stat i={2} label="Spot checks" value="not verified" hint="real models get no output check yet" />
        )}
        <Stat i={3} label="Slashings" value={slashes} format={(n) => Math.round(n).toString()} hint="missed deliveries settled" />
      </StatGrid>

      <div className={pages.section}>
        <Rise>
          <Panel
            title="Leaderboard"
            subtitle="Score = 50% share of sold tokens delivered + 20% uptime + 20% spot checks passed + 10% latency (full marks at 500 ms or less, zero at 5 s), the formula the CUSP program computes. Real models get no output check yet: their spot-check part is not verified and counts as a neutral 50%."
            flush
          >
            {!providers.data ? (
              <div style={{ padding: 24 }}>
                <Skeleton h={240} />
              </div>
            ) : (
              <div className={ui.tableWrap}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Provider</th>
                      <th style={{ minWidth: 160 }}>Score</th>
                      <th className={ui.num}>Delivered</th>
                      <th className={ui.num}>Uptime</th>
                      <th className={ui.num}>Latency p50 / p95</th>
                      <th className={ui.num}>Spot checks</th>
                      <th className={ui.num}>Slashed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ranked.map(({ p, score }, i) => {
                      const expanded = open === p.id;
                      const mine = p.owner === signer?.publicKey;
                      return (
                        <Fragment key={p.id}>
                          <tr id={p.id} className={cx(ui.rowLink, expanded && styles.rowOpen)} onClick={() => setOpen(expanded ? null : p.id)} aria-expanded={expanded}>
                            <td className={cx(ui.mono, styles.rank)}>{i + 1}</td>
                            <td>
                              <div className={ui.cellStack}>
                                <span className={ui.strong}>
                                  {p.name} {mine ? <Badge variant="tag" tone="blue" mono>you</Badge> : null}{" "}
                                  {p.attestation ? (
                                    <Badge variant="tag" tone="violet" mono>
                                      attested
                                    </Badge>
                                  ) : null}
                                </span>
                                <span className={ui.cellSub}>{p.models.join(" · ")}</span>
                              </div>
                            </td>
                            <td>
                              <div className={styles.scoreCell}>
                                <span className={styles.scoreNum}>{score.toFixed(1)}</span>
                                <Meter value={score} max={100} tone={score > 95 ? "green" : score > 90 ? "blue" : "red"} label="Score" />
                              </div>
                            </td>
                            <td className={ui.num}>{pct(p.record.deliveredShare)}</td>
                            <td className={ui.num}>{pct(p.record.uptime)}</td>
                            <td className={ui.num}>
                              {p.record.latencyP50Ms} / {p.record.latencyP95Ms} ms
                            </td>
                            <td className={ui.num}>
                              {spotChecksApply(p.models) ? (
                                `${p.record.spotChecksPassed}/${p.record.spotChecksRun}`
                              ) : (
                                <span className={ui.muted} title="Real models get no output check until statistical verification ships; this part of the Score counts as a neutral 50%.">
                                  not verified
                                </span>
                              )}
                            </td>
                            <td className={ui.num}>{p.record.slashEvents.length ? <span className={styles.slashed}>{p.record.slashEvents.length}</span> : "0"}</td>
                          </tr>
                          <AnimatePresence initial={false}>
                            {expanded ? (
                              <tr className={styles.detailRow}>
                                <td colSpan={8}>
                                  <motion.div
                                    initial={{ height: 0, opacity: 0 }}
                                    animate={{ height: "auto", opacity: 1 }}
                                    exit={{ height: 0, opacity: 0 }}
                                    transition={{ type: "spring", duration: 0.45, bounce: 0 }}
                                    style={{ overflow: "hidden" }}
                                  >
                                    <ProviderDetail provider={p} blocks={(blocks.data ?? []).filter((b) => b.providerId === p.id)} />
                                  </motion.div>
                                </td>
                              </tr>
                            ) : null}
                          </AnimatePresence>
                        </Fragment>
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

function ProviderDetail({ provider: p, blocks }: { provider: Provider; blocks: Block[] }) {
  const history = blocks.filter((b) => b.clearingPrice != null).sort((a, b) => a.deliveryMonth.localeCompare(b.deliveryMonth));
  const volume = history.reduce((s, b) => s + b.ledger.proceeds, 0);
  return (
    <div className={styles.detail}>
      <div className={styles.detailCol}>
        <p className={styles.detailTitle}>Blocks sold</p>
        <div className={styles.blocks}>
          {history.map((b) => {
            const share = b.sold ? b.delivered / b.sold : 0;
            return (
              <Link key={b.id} href={`/app/blocks/${b.id}`} className={styles.blockChip} title={`${b.mint}: ${pct(share)} delivered`}>
                <span className={styles.blockBar}>
                  <span style={{ height: `${Math.max(4, share * 100)}%`, background: b.status === "settled" && share < 1 ? "var(--color-red)" : modelInfo(b.model).color }} />
                </span>
                <span className={styles.blockLabel}>{month(b.deliveryMonth).replace(" 20", " ’")}</span>
              </Link>
            );
          })}
        </div>
        <p className={styles.detailMeta}>
          {history.length} blocks · {usdCompact(volume)} sold · logging since {new Date(p.record.loggingSince).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
        </p>
      </div>
      <div className={styles.detailCol}>
        <p className={styles.detailTitle}>Slashing history</p>
        {p.record.slashEvents.length === 0 ? (
          <p className={cx("t-body-14", ui.muted)}>No missed deliveries.</p>
        ) : (
          <ul className={styles.slashes}>
            {p.record.slashEvents.map((s) => (
              <li key={s.blockId + s.at}>
                <span className={ui.mono}>{tokens(s.undeliveredTokens)} missed</span>
                <span className={ui.muted}>
                  {usd(s.refund)} refunded + {usd(s.penalty)} penalty · {dateTime(s.at)}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className={styles.detailMeta}>Bond posted: {usd(p.bond)} · endpoint {p.endpoint}</p>
      </div>
    </div>
  );
}
