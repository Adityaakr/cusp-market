"use client";

/** Leaderboard: every provider ranked by score (reliability, passed checks, speed), with what they serve. */
import Link from "next/link";
import { useMemo, useState } from "react";
import { standing } from "@/lib/cusp/onboarding";
import { addr, num, score } from "@/lib/cusp/format";
import { useQuery } from "../api";
import { Empty, ErrorNote, Input, Meter, MiniLink, PageHeader, Panel, Segmented, Skeleton, SourceTag, StatusTag, cx, ui } from "../ui";
import pages from "../pages.module.css";

type Filter = "all" | "online";

/** Every provider starts here; until the verifier's checks move it, the provider has no scored history. */
const START_BPS = 5000;
const scored = (p: { score_bps: number }) => p.score_bps !== START_BPS;

export function LeaderboardView() {
  const providers = useQuery((a) => a.providers(), [], { refreshMs: 30_000 });
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return [...(providers.data ?? [])]
      .filter((p) => (filter === "online" ? p.connected : true))
      .filter((p) => !s || `${p.name} ${p.provider} ${p.models.join(" ")}`.toLowerCase().includes(s))
      .sort((a, b) => Number(scored(b)) - Number(scored(a)) || Number(b.connected) - Number(a.connected) || b.score_bps - a.score_bps);
  }, [providers.data, q, filter]);
  const top = rows.find(scored);

  return (
    <>
      <PageHeader
        eyebrow="network"
        title="Leaderboard"
        tag={<SourceTag source={providers.source} />}
        description="Every provider on the network, ranked by score: how reliably it answers, how its checks went, and how fast it is. Routing prefers higher scores within your price limit."
        actions={<MiniLink href="/app/leaderboard/referrals">Referrals leaderboard</MiniLink>}
      />
      <section className={pages.section}>
        <Panel
          title={providers.data ? `${num(rows.length)} ${rows.length === 1 ? "provider" : "providers"}` : "Providers"}
          actions={
            <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <Input placeholder="Search name, address or model" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search providers" />
              <Segmented
                label="Provider filter"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: "all", label: "All" },
                  { value: "online", label: "Online now" },
                ]}
              />
            </span>
          }
          flush
        >
          {providers.error ? (
            <div style={{ padding: 16 }}>
              <ErrorNote error={providers.error} onRetry={providers.reload} />
            </div>
          ) : !providers.data ? (
            <div style={{ padding: 16, display: "grid", gap: 10 }}>
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} h={18} />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <div style={{ padding: 16 }}>
              <Empty title={q ? `No provider matches “${q}”` : "No providers online"}>{q ? "Try a model id or part of an address." : "Switch to All to see providers that are offline right now."}</Empty>
            </div>
          ) : (
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Pl.</th>
                    <th>Provider</th>
                    <th>Status</th>
                    <th>Models</th>
                    <th className={ui.num}>Nodes</th>
                    <th style={{ minWidth: 180 }}>Score</th>
                    <th className={ui.num}>Gap</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p, i) => (
                    <tr key={p.provider}>
                      <td>
                        <span className={cx(ui.place, p === top && p.connected && ui.placeFirst)}>{i + 1}</span>
                      </td>
                      <td>
                        <Link className={ui.rowLink} href={`/app/providers/${p.provider}`}>
                          <span className={ui.cellStack}>
                            <span>{p.name}</span>
                            <span className={ui.cellSub}>
                              <span className={ui.mono}>{addr(p.provider, 4)}</span>
                              <span className={ui.vrule} aria-hidden="true" />
                              {p.operator === "cusp" ? "run by CUSP" : "independent"}
                            </span>
                          </span>
                        </Link>
                      </td>
                      <td>
                        <StatusTag status={p.connected ? (standing(p.chain_status, p.community_only)?.status ?? (p.status === "active" ? "active" : "probation")) : "suspended"} label={p.connected ? (standing(p.chain_status, p.community_only)?.label ?? p.status) : "offline"} />
                      </td>
                      <td className={ui.muted}>{p.models.length ? p.models.join(", ") : "—"}</td>
                      <td className={ui.num}>{p.nodes}</td>
                      <td>
                        {scored(p) ? (
                          <span style={{ display: "grid", gridTemplateColumns: "48px minmax(0, 1fr)", gap: 10, alignItems: "center" }}>
                            <span className={ui.mono}>{(p.score_bps / 100).toFixed(2)}</span>
                            <Meter value={p.score_bps} max={10_000} label={`Score ${score(p.score_bps)} of 100`} />
                          </span>
                        ) : (
                          <span className={ui.cellStack}>
                            <span>New</span>
                            <span className={ui.cellSub}>building history</span>
                          </span>
                        )}
                      </td>
                      <td className={`${ui.num} ${ui.mono}`}>{!scored(p) || !top ? "—" : p === top ? "leader" : top.score_bps === p.score_bps ? "tie" : `−${((top.score_bps - p.score_bps) / 100).toFixed(2)}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <p className={pages.fine} style={{ marginTop: 12 }}>
          Scores are out of 100. Every provider starts at 50 and the verifier's checks move it from there; until they do, the provider shows as New and ranks after scored providers.
        </p>
      </section>
    </>
  );
}
