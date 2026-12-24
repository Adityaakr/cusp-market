"use client";

/**
 * A provider's public record (/app/providers/<authority>): status and score, every endpoint with its price, tier
 * and speed, the verifier's admission checks, and incidents. Fields the gateway does not serve yet say so.
 */
import Link from "next/link";
import { ApiError } from "@/lib/cusp/api";
import { communityOnly, standing } from "@/lib/cusp/onboarding";
import { addr, dateTime, microUsdc, ms, num, perM, score, tps } from "@/lib/cusp/format";
import { useCopy, useQuery } from "../api";
import { CheckList, Empty, ErrorNote, MiniButton, MiniLink, PageHeader, Panel, Skeleton, SourceTag, Stat, StatGrid, StatusTag, TierTag, ui } from "../ui";
import pages from "../pages.module.css";
import { BACKSTOP_MS, useLive } from "../provider/useProvider";
import { useRouteId } from "../useRouteId";

export function ProviderPage() {
  const { id, ready } = useRouteId();
  const live = useLive(id ?? null);
  const p = useQuery((a) => a.provider(id ?? ""), [id], { enabled: !!id, refreshMs: live.data ? BACKSTOP_MS : 15_000, rev: live.data?.rev });
  const adm = useQuery((a) => a.admission(id ?? ""), [id], { enabled: !!id, rev: live.data?.rev });
  const copy = useCopy();

  if (!ready) return <Skeleton h={240} />;
  if (!id) return <Empty title="No provider in this address" action={<MiniLink href="/app/leaderboard">Leaderboard</MiniLink>} />;
  if (p.error) {
    if (p.error instanceof ApiError && p.error.status === 404) {
      return (
        <Empty title="No provider with this address" action={<MiniLink href="/app/leaderboard">Leaderboard</MiniLink>}>
          <span className={ui.mono}>{id}</span> is not known to {p.source === "sample" ? "the sample data" : "the gateway"}.
        </Empty>
      );
    }
    return <ErrorNote error={p.error} onRetry={p.reload} />;
  }

  const d = p.data;
  const eps = d?.endpoints ?? [];
  const routable = eps.filter((e) => e.routable).length;
  const best = eps.length ? Math.max(...eps.map((e) => e.score_bps)) : null;
  const place = standing(live.data?.chain_status ?? d?.chain_status, communityOnly(d?.endpoints));
  const online = eps.some((e) => e.connected);

  return (
    <>
      <PageHeader
        eyebrow="provider"
        title={d ? d.name : <Skeleton w={220} h={32} />}
        tag={<SourceTag source={p.source} />}
        description={
          <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span className={ui.mono}>{addr(id, 6)}</span>
            <MiniButton onClick={() => copy(id, "Address copied")}>Copy address</MiniButton>
            {d ? <span>{d.operator === "cusp" ? "run by CUSP" : "independent operator"}</span> : null}
          </span>
        }
        actions={<MiniLink href="/app/leaderboard">Leaderboard</MiniLink>}
      />

      <section className={pages.section}>
        <StatGrid cols={4}>
          <Stat
            label="Status"
            value={d ? (online ? (place?.label ?? d.status) : "offline") : null}
            hint={d ? <StatusTag status={online ? (d.status === "active" ? "active" : "probation") : "suspended"} label={online ? "online" : "no node connected"} /> : undefined}
          />
          <Stat label="Best score" value={d ? (best == null ? "—" : score(best)) : null} hint="Out of 100: reliability, checks and speed" />
          <Stat label="Requests, 24h" value={d ? (d.last_24h?.requests == null ? "—" : num(d.last_24h.requests)) : null} hint={d?.last_24h?.ok != null ? `${num(d.last_24h.ok)} answered` : d ? "Not reported" : undefined} />
          <Stat label="Stake" value={d ? (d.stake_micro ? microUsdc(d.stake_micro) : "—") : null} hint={d && !d.stake_micro ? "Not reported by the gateway yet" : "Locked on chain; slashed for proven faults"} />
        </StatGrid>
      </section>

      <section className={pages.section}>
        <Panel title="Endpoints" subtitle={d ? `${routable} of ${eps.length} routable. Prices are what a buyer pays: the provider's price plus 3% for CUSP's fee and the model developer's share.` : undefined} flush>
          {!d ? (
            <div style={{ padding: 16 }}>
              <Skeleton h={80} />
            </div>
          ) : eps.length === 0 ? (
            <div style={{ padding: 16 }}>
              <Empty title="No endpoints">This provider does not offer a model right now.</Empty>
            </div>
          ) : (
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Model</th>
                    <th className={ui.num}>Price in / out per 1M</th>
                    <th>Tier</th>
                    <th className={ui.num}>Score</th>
                    <th className={ui.num}>First token p50</th>
                    <th className={ui.num}>Speed</th>
                    <th className={ui.num}>Uptime 7d</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {eps.map((e) => (
                    <tr key={`${e.node}-${e.model}`}>
                      <td>
                        <Link className={ui.rowLink} href={`/app/models/${e.model}`}>
                          <span className={ui.cellStack}>
                            <span>{e.model}</span>
                            <span className={ui.cellSub}>
                              {e.quantization}, {e.engine ?? "engine not reported"}
                              {e.gpu_class ? `, ${e.gpu_class}` : ""}
                            </span>
                          </span>
                        </Link>
                      </td>
                      <td className={ui.num}>{e.pricing ? `${perM(e.pricing.prompt)} / ${perM(e.pricing.completion)}` : "—"}</td>
                      <td>
                        <TierTag tier={e.tier} />
                      </td>
                      <td className={ui.num}>{score(e.score_bps)}</td>
                      <td className={ui.num}>{ms(e.ttft_p50_ms)}</td>
                      <td className={ui.num}>{tps(e.tps_p50)}</td>
                      <td className={ui.num}>{e.uptime_7d == null ? "—" : `${(e.uptime_7d * 100).toFixed(1)}%`}</td>
                      <td>
                        <StatusTag status={e.routable ? "active" : e.connected ? e.status : "suspended"} label={e.routable ? "routable" : e.connected ? (e.reason ?? e.status) : "offline"} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </section>

      <section className={pages.section}>
        <div className={pages.twoColWide}>
          <Panel title="Admission and canary checks" subtitle="The verifier's latest report per model: whether the endpoint serves the build it claims, at the speed it posts.">
            {adm.error ? (
              <ErrorNote error={adm.error} onRetry={adm.reload} />
            ) : !adm.data ? (
              <Skeleton h={60} />
            ) : adm.data.length === 0 ? (
              <Empty title="No checks have run yet">The checks start on their own once a registered node is online with a model CUSP has reference answers for.</Empty>
            ) : (
              <div className={pages.stack}>
                {adm.data.map((r) => (
                  <div key={r.id} className={pages.stack}>
                    <p className={pages.fine}>
                      <b>{r.model}</b><span className={ui.vrule} aria-hidden="true" />{r.passed ? "passed" : "failed"}<span className={ui.vrule} aria-hidden="true" />{dateTime(r.at)}
                    </p>
                    <CheckList rows={r.checks.map((c) => ({ key: c.name, label: c.name, ok: c.ok, detail: c.ok ? c.detail : (c.fix ?? c.detail) }))} />
                  </div>
                ))}
              </div>
            )}
          </Panel>
          <Panel title="Incidents" subtitle="Proven faults, outages and suspensions, with the evidence hash when the verifier posted one.">
            {!d ? (
              <Skeleton h={60} />
            ) : d.incidents == null ? (
              <p className={pages.fine}>The gateway does not publish incidents yet.</p>
            ) : d.incidents.length === 0 ? (
              <Empty title="No incidents">Nothing has been recorded against this provider.</Empty>
            ) : (
              <ul className={pages.stack} style={{ listStyle: "none", margin: 0, padding: 0 }}>
                {d.incidents.map((i) => (
                  <li key={i.id}>
                    <p>
                      <b>{i.title}</b> <span className={ui.muted}><span className={ui.vrule} aria-hidden="true" />{dateTime(i.at)}{i.resolved_at ? `, resolved ${dateTime(i.resolved_at)}` : ", open"}</span>
                    </p>
                    <p className={pages.fine}>{i.detail}</p>
                    {i.evidence ? <p className={`${pages.fine} ${ui.mono}`}>evidence {i.evidence.slice(0, 16)}…</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </section>
    </>
  );
}
