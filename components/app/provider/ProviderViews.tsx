"use client";

/**
 * Provider console: Activity (onboarding when there is no node yet), Nodes (connections, endpoints, admission and
 * canary checks with what to fix) and Earnings (credited, unsettled, withheld, vouchers; settle and withdraw from
 * the node, which holds the keys).
 */
import Link from "next/link";
import { useMemo, type ReactNode } from "react";
import type { ApiProviderActivity, ApiProviderDetail } from "@/lib/cusp/api-types";
import { communityOnly, standing } from "@/lib/cusp/onboarding";
import { addr, dateTime, day, hexShort, microUsdc, ms, num, perM, relTime, score, speedWords, tps } from "@/lib/cusp/format";
import { Updated, useCopy, useNow, useQuery } from "../api";
import { CheckList, CodeBlock, Empty, ErrorNote, MiniLink, PageHeader, Panel, Skeleton, SourceTag, Stat, StatGrid, StatusTag, TierTag, cx, ui } from "../ui";
import { ConnectNode } from "./ConnectNode";
import { NextSteps } from "./NextSteps";
import { PricesPanel } from "./Registration";
import { BACKSTOP_MS, NotAProvider, ProviderFrame, type ProviderCtx } from "./useProvider";
import pages from "../pages.module.css";
import styles from "./Provider.module.css";

/* ---------- shared ---------- */

function Bars({ values, labels, format, title }: { values: number[]; labels: string[]; format: (n: number) => string; title: string }) {
  const max = Math.max(1, ...values);
  return (
    <figure className={styles.bars} aria-label={title}>
      <div className={styles.barsPlot}>
        {values.map((v, i) => (
          <div key={i} className={styles.barCol} title={`${labels[i]}: ${format(v)}`}>
            <div className={styles.bar} style={{ height: `${(v / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <figcaption className={styles.barsAxis}>
        <span>{labels[0]}</span>
        <span>{labels[labels.length - 1]}</span>
      </figcaption>
    </figure>
  );
}

function Header({ title, eyebrow = "provider", description, ctx, source }: { title: string; eyebrow?: string; description: ReactNode; ctx?: ProviderCtx; source?: "live" | "sample" }) {
  return (
    <PageHeader
      eyebrow={eyebrow}
      title={title}
      tag={<SourceTag source={source} />}
      description={
        ctx ? (
          <>
            {ctx.detail.data?.name ?? addr(ctx.authority, 6)}<span className={ui.vrule} aria-hidden="true" /><span className={ui.mono}>{addr(ctx.authority, 6)}</span>
            {ctx.mine ? ", your wallet" : ""}
            <br />
            {description} <Updated q={ctx.live.data ? ctx.live : ctx.detail} />
          </>
        ) : (
          description
        )
      }
      actions={ctx ? <MiniLink href={`/app/providers/${ctx.authority}`}>Public record</MiniLink> : undefined}
    />
  );
}

/** The activity read, with nodes and earnings as of the last few seconds from the live poll. */
function useActivity({ authority, live }: ProviderCtx) {
  const act = useQuery((a) => a.activity(authority), [authority], { refreshMs: live.data ? BACKSTOP_MS : 15_000, rev: live.data?.rev });
  const l = live.data;
  const data = useMemo(() => {
    const a = act.data;
    if (!a || !l || act.source !== "live") return a;
    const vouchers = l.earnings.channel ? a.earnings.vouchers.map((v) => (v.channel === l.earnings.channel ? { ...v, cumulativeMicro: l.earnings.voucher_micro ?? v.cumulativeMicro, settledMicro: l.earnings.settled_micro } : v)) : a.earnings.vouchers;
    return { ...a, nodes: l.nodes, earnings: { ...a.earnings, unsettled_micro: l.earnings.unsettled_micro, vouchers } };
  }, [act.data, act.source, l]);
  return { ...act, data };
}

/** The parts of the activity that the gateway does not serve yet say so, and show sample data, labelled. */
function ActivityNote({ source }: { source: "live" | "sample" | undefined }) {
  return source === "sample" ? <p className={pages.fine}>Nodes, hourly activity, errors and earnings are sample data until the gateway serves them; live figures above come from the provider record.</p> : null;
}

/* ---------- Activity ---------- */

export function ProviderActivityView() {
  return (
    <ProviderFrame
      none={(reason) => (
        <>
          <Header title="Run a node and earn" description="Your machine serves open models to developers and agents through CUSP. Every answer it signs is a receipt; every receipt it signs earns your posted price." />
          <ConnectNode reason={reason} />
        </>
      )}
    >
      {(ctx) => <ActivityBody ctx={ctx} />}
    </ProviderFrame>
  );
}

function ActivityBody({ ctx }: { ctx: ProviderCtx }) {
  const act = useActivity(ctx);
  const now = useNow(30_000);
  const d = ctx.detail.data!;
  const a = act.data;
  const place = standing(ctx.live.data?.chain_status ?? d.chain_status, communityOnly(d.endpoints));
  const best = Math.max(0, ...d.endpoints.map((e) => e.score_bps));
  const routable = d.endpoints.filter((e) => e.routable).length;
  return (
    <>
      <Header title="Activity" ctx={ctx} source={ctx.detail.source} description={`Requests, errors and earnings across ${ctx.mine ? "your" : "this provider's"} nodes.`} />
      <NextSteps ctx={ctx} />
      <section className={pages.section}>
        <StatGrid cols={4}>
          <Stat label="Requests, 24h" value={d.last_24h ? num(d.last_24h.requests) : "—"} hint={d.last_24h ? `${num(d.last_24h.ok)} answered` : "Not reported yet"} />
          <Stat label="Earned, 24h" value={d.last_24h?.earned_micro != null ? microUsdc(d.last_24h.earned_micro) : a ? microUsdc(a.earnings.today_micro) : null} hint={d.last_24h?.earned_micro != null ? ctx.mine ? "Credited to your payment channel" : "Credited to its payment channel" : "From the activity feed"} />
          <Stat label="Endpoints routable" value={`${routable} of ${d.endpoints.length}`} hint={<StatusTag status={place?.status ?? d.status} label={place?.label} />} />
          <Stat label="Best score" value={score(best)} hint="0 to 100, from reliability, checks and latency" />
        </StatGrid>
      </section>

      <section className={pages.section}>
        <div className={pages.twoColWide}>
          <Panel title="Requests, last 24 hours" actions={<SourceTag source={act.source} />}>
            {act.error ? <ErrorNote error={act.error} onRetry={act.reload} /> : !a ? <Skeleton h={140} /> : <HourBars a={a} now={now} />}
            <ActivityNote source={act.source} />
          </Panel>
          <Panel title="Recent errors" subtitle="Failed requests are not billed. A receipt fault also withholds your share." actions={<SourceTag source={act.source} />}>
            {!a ? <Skeleton h={140} /> : a.errors.length === 0 ? <Empty title="No errors in the last 24 hours" /> : <ErrorList a={a} now={now} />}
          </Panel>
        </div>
      </section>

      <section className={pages.section}>
        <EndpointsPanel d={d} mine={ctx.mine} />
      </section>
    </>
  );
}

function HourBars({ a, now }: { a: ApiProviderActivity; now: number }) {
  const total = a.hours.reduce((s, h) => s + h.requests, 0);
  const errs = a.hours.reduce((s, h) => s + h.errors, 0);
  return (
    <div className={pages.stack}>
      <Bars title="Requests per hour" values={a.hours.map((h) => h.requests)} labels={a.hours.map((h) => `${relTime(h.hour, now)}`)} format={(n) => `${num(n)} requests`} />
      <p className={pages.fine}>
        {num(total)} requests, {num(errs)} failed ({total ? ((errs / total) * 100).toFixed(1) : "0"}%).
      </p>
    </div>
  );
}

function ErrorList({ a, now }: { a: ApiProviderActivity; now: number }) {
  return (
    <ul className={styles.errors}>
      {a.errors.slice(0, 6).map((e, i) => (
        <li key={i}>
          <div className={styles.errorHead}>
            <StatusTag status="error" label={e.code} />
            <span className={ui.muted}>
              {e.model}<span className={ui.vrule} aria-hidden="true" />{relTime(e.at, now)}
            </span>
          </div>
          <p>{e.message}</p>
          {e.request_id ? <span className={ui.cellSub}>{e.request_id}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function EndpointsPanel({ d, mine }: { d: ApiProviderDetail; mine: boolean }) {
  return (
    <Panel title="Endpoints" subtitle={`One per model ${mine ? "you offer" : "it offers"}. Only routable endpoints get traffic.`} flush>
      {d.endpoints.length === 0 ? (
        <div style={{ padding: 16 }}>
          <Empty title="No endpoint yet">Endpoints appear when a node connects with a model that matches one of your offers.</Empty>
        </div>
      ) : (
        <div className={ui.tableWrap}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>Model</th>
                <th>{mine ? "Your price" : "Price"}, in / out per 1M</th>
                <th>Tier</th>
                <th className={ui.num}>Score</th>
                <th className={ui.num}>TTFT p50</th>
                <th className={ui.num}>Speed</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {d.endpoints.map((e) => (
                <tr key={`${e.node}-${e.model}`}>
                  <td>
                    <Link className={ui.rowLink} href={`/app/models/${e.model}`}>
                      <span className={ui.cellStack}>
                        <span>{e.model}</span>
                        <span className={ui.cellSub}>{e.quantization}</span>
                      </span>
                    </Link>
                  </td>
                  <td className={ui.mono}>{e.pricing ? `${perM(e.pricing.provider_prompt)} / ${perM(e.pricing.provider_completion)}` : "No offer"}</td>
                  <td>
                    <TierTag tier={e.tier} />
                  </td>
                  <td className={ui.num}>{score(e.score_bps)}</td>
                  <td className={ui.num}>{ms(e.ttft_p50_ms)}</td>
                  <td className={ui.num}>{tps(e.tps_p50)}</td>
                  <td>
                    <span className={ui.cellStack}>
                      <StatusTag status={e.routable ? "active" : e.status} label={e.routable ? "routable" : e.connected ? e.status : "offline"} />
                      {e.reason ? <span className={ui.cellSub}>{e.reason}</span> : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/* ---------- Nodes ---------- */

export function ProviderNodesView() {
  return <ProviderFrame none={(reason, authority) => <><Header title="Nodes" description="Your machines and the checks they pass." /><NotAProvider reason={reason} authority={authority} /></>}>{(ctx) => <NodesBody ctx={ctx} />}</ProviderFrame>;
}

function NodesBody({ ctx }: { ctx: ProviderCtx }) {
  const act = useActivity(ctx);
  const place = standing(ctx.live.data?.chain_status ?? ctx.detail.data?.chain_status, communityOnly(ctx.detail.data?.endpoints));
  const checks = useQuery((a) => a.admission(ctx.authority), [ctx.authority], { refreshMs: BACKSTOP_MS, rev: ctx.live.data?.rev });
  const now = useNow(30_000);
  const copy = useCopy();
  return (
    <>
      <Header title="Nodes" ctx={ctx} source={ctx.detail.source} description="Each node dials out to the gateway, so it needs no open port. Admission runs when an endpoint first connects; canaries keep checking it after." />
      <NextSteps ctx={ctx} />
      <section className={pages.section}>
        <Panel title="Connections" actions={<SourceTag source={act.source} />} flush>
          {act.error ? (
            <div style={{ padding: 16 }}>
              <ErrorNote error={act.error} onRetry={act.reload} />
            </div>
          ) : !act.data ? (
            <div style={{ padding: 16 }}>
              <Skeleton h={60} />
            </div>
          ) : act.data.nodes.length === 0 ? (
            <div style={{ padding: 16 }}>
              <Empty title="No node has connected">Run cusp-node start on your machine; it shows here within a few seconds.</Empty>
            </div>
          ) : (
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Node</th>
                    <th>State</th>
                    <th>Engine</th>
                    <th>Models</th>
                    <th className={ui.num}>In flight</th>
                    <th className={ui.num}>Last seen</th>
                  </tr>
                </thead>
                <tbody>
                  {act.data.nodes.map((n) => (
                    <tr key={n.node}>
                      <td>
                        <span className={ui.cellStack}>
                          <span className={ui.mono}>{addr(n.node, 6)}</span>
                          <span className={ui.cellSub}>cusp-node {n.version ?? "version not reported"}</span>
                        </span>
                      </td>
                      <td>
                        <StatusTag status={n.connected ? (n.phase === "serving" ? "active" : "probation") : "suspended"} label={n.connected ? n.phase : "offline"} />
                      </td>
                      <td>
                        <span className={ui.cellStack}>
                          <span>{n.engine ?? "—"}</span>
                          <span className={ui.cellSub}>{n.gpu_class ?? "hardware not reported"}</span>
                        </span>
                      </td>
                      <td className={ui.muted}>{n.models.join(", ")}</td>
                      <td className={ui.num}>
                        {n.in_flight} / {n.capacity}
                      </td>
                      <td className={ui.num}>{relTime(n.last_seen, now)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div style={{ padding: "0 16px 16px" }}>
            <ActivityNote source={act.source} />
          </div>
        </Panel>
      </section>

      <PricesPanel ctx={ctx} />
      <PublishedPanel ctx={ctx} />

      <section className={pages.section} id="admission">
        <Panel title="Admission and canary checks" subtitle={place?.detail ?? "The verifier's latest report per model. A failed check says what to fix."} actions={place ? <StatusTag status={place.status} label={place.label} /> : <SourceTag source={checks.source} />}>
          {checks.error ? (
            <div className={pages.stack}>
              <ErrorNote error={checks.error} onRetry={checks.reload} />
              <p className={pages.fine}>Your node can always read its own results, signed with its receipt key:</p>
              <CodeBlock code="cusp-node checks" label="shell" onCopy={(c) => copy(c, "Command copied")} />
            </div>
          ) : !checks.data ? (
            <Skeleton h={160} />
          ) : checks.data.length === 0 ? (
            <Empty title="No checks have run yet">They start on their own within minutes of a registered node coming online. CUSP has reference answers for the 4-bit Qwen3 8B build so far; other builds are checked once theirs are added.</Empty>
          ) : (
            <div className={styles.reports}>
              {checks.data.map((r) => (
                <article key={`${r.model}@${r.manifestRoot}`} className={cx(styles.report, !r.passed && styles.reportFail)}>
                  <div className={styles.reportHead}>
                    <span className={ui.cellStack}>
                      <b>{r.model}</b>
                      <span className={ui.cellSub}>
                        {dateTime(r.at)}<span className={ui.vrule} aria-hidden="true" />manifest {r.manifestRoot.slice(0, 8)}…
                      </span>
                    </span>
                    <StatusTag status={r.passed ? "ok" : "error"} label={r.passed ? "passed" : "failed"} />
                  </div>
                  <CheckList
                    rows={r.checks.map((c) => ({
                      key: c.name,
                      label: c.name,
                      ok: c.ok,
                      detail: (
                        <>
                          {c.detail}
                          {!c.ok && c.fix ? (
                            <span className={styles.fix}>
                              <b>What to fix:</b> {c.fix}
                            </span>
                          ) : null}
                        </>
                      ),
                    }))}
                  />
                </article>
              ))}
            </div>
          )}
        </Panel>
      </section>
    </>
  );
}

/** Models this provider publishes under its own name, as buyers see them. */
function PublishedPanel({ ctx }: { ctx: ProviderCtx }) {
  const models = useQuery((a) => a.models(), [], { refreshMs: BACKSTOP_MS });
  const copy = useCopy();
  if (!models.data || models.source !== ctx.detail.source) return null;
  const rows = models.data.filter((m) => m.cusp.community && m.cusp.creator?.provider === ctx.authority);
  if (!rows.length && !ctx.mine) return null;
  return (
    <section className={pages.section} id="published">
      <Panel title={ctx.mine ? "Models you publish" : "Models it publishes"} subtitle="Served under the provider's own name, outside the catalogue. Buyers ask for them by their full id." flush={rows.length > 0}>
        {rows.length ? (
          <div className={ui.tableWrap}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Build</th>
                  <th>Speed</th>
                  <th>Fingerprint</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <Link className={ui.rowLink} href={`/app/models/${m.id}`}>
                        <span className={ui.cellStack}>
                          <span>{m.name}</span>
                          <span className={ui.cellSub}>{m.id}</span>
                        </span>
                      </Link>
                    </td>
                    <td className={ui.mono}>{m.cusp.quantization}</td>
                    <td>{speedWords(m.cusp.speed)}</td>
                    <td className={ui.mono} title={m.cusp.fingerprint}>
                      {hexShort(m.cusp.fingerprint)}
                    </td>
                    <td className={m.cusp.endpoints ? undefined : ui.muted}>{m.cusp.endpoints ? "Online" : "Offline"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className={pages.stack}>
            <p className={pages.fine}>Any chat model that runs on your machine can be served, however slowly. This hashes the file, loads it, times a real answer and adds it to your node. It is listed here, and for buyers, once it has a price.</p>
            <CodeBlock code={"cusp-node models list             # what is on this machine\ncusp-node models publish <name>   # or the path of a model file"} label="shell" onCopy={(c) => copy(c, "Commands copied")} />
          </div>
        )}
      </Panel>
    </section>
  );
}

/* ---------- Earnings ---------- */

export function ProviderEarningsView() {
  return <ProviderFrame none={(reason, authority) => <><Header title="Earnings" description="What you have earned, settled and can withdraw." /><NotAProvider reason={reason} authority={authority} /></>}>{(ctx) => <EarningsBody ctx={ctx} />}</ProviderFrame>;
}

function EarningsBody({ ctx }: { ctx: ProviderCtx }) {
  const act = useActivity(ctx);
  const copy = useCopy();
  const now = useNow(30_000);
  const e = act.data?.earnings;
  return (
    <>
      <Header title="Earnings" ctx={ctx} source={act.source} description="CUSP credits your share of every checked answer to a payment channel it funds for you, and signs a voucher for the running total. You settle the voucher on chain into your own wallet." />
      {act.error ? (
        <ErrorNote error={act.error} onRetry={act.reload} />
      ) : (
        <>
          <section className={pages.section}>
            <StatGrid cols={4}>
              <Stat label="Today" value={e ? microUsdc(e.today_micro) : null} />
              <Stat label="Last 7 days" value={e ? microUsdc(e.week_micro) : null} />
              <Stat label="Not yet settled" value={e ? microUsdc(e.unsettled_micro) : null} hint="Voucher total minus what the channel has paid out" />
              <Stat label="Withheld, 7 days" value={e ? microUsdc(e.withheld_micro) : null} hint="Answers whose receipts failed checks, or usage the recount disallowed" />
            </StatGrid>
            <ActivityNote source={act.source} />
          </section>

          <section className={pages.section}>
            <div className={pages.twoColWide}>
              <Panel title="Earned per day">
                {!e ? <Skeleton h={140} /> : <Bars title="Earned per day" values={e.days.map((x) => Number(x.earned_micro))} labels={e.days.map((x) => day(x.day))} format={(n) => microUsdc(n)} />}
              </Panel>
              <Panel title="Settle and withdraw" subtitle="Both run from your node, which holds your keys. Settling is permissionless; you pay the network fee.">
                <div className={pages.stack}>
                  <CodeBlock code={"cusp-node earnings --chain   # vouchers against the channel accounts\ncusp-node settle             # pay the latest voucher into your wallet"} label="shell" onCopy={(c) => copy(c, "Commands copied")} />
                  <CodeBlock code={"cusp-node withdraw --to <address> --amount 1.5"} label="shell" onCopy={(c) => copy(c, "Command copied")} />
                </div>
              </Panel>
            </div>
          </section>

          <section className={pages.section}>
            <Panel title="Vouchers" subtitle="The latest signed running total per channel. Each one replaces the last." flush>
              {!e ? (
                <div style={{ padding: 16 }}>
                  <Skeleton h={40} />
                </div>
              ) : e.vouchers.length === 0 ? (
                <div style={{ padding: 16 }}>
                  <Empty title="No voucher yet">The first voucher arrives with the first paid answer your node serves.</Empty>
                </div>
              ) : (
                <div className={ui.tableWrap}>
                  <table className={ui.table}>
                    <thead>
                      <tr>
                        <th>Channel</th>
                        <th className={ui.num}>Voucher total</th>
                        <th className={ui.num}>Settled</th>
                        <th className={ui.num}>To settle</th>
                        <th className={ui.num}>Signed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {e.vouchers.map((v) => (
                        <tr key={v.channel}>
                          <td className={ui.mono}>{addr(v.channel, 6)}</td>
                          <td className={ui.num}>{microUsdc(v.cumulativeMicro)}</td>
                          <td className={ui.num}>{microUsdc(v.settledMicro)}</td>
                          <td className={ui.num}>{microUsdc(Number(v.cumulativeMicro) - Number(v.settledMicro))}</td>
                          <td className={ui.num}>{v.issued_at ? relTime(v.issued_at, now) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </section>
        </>
      )}
    </>
  );
}
