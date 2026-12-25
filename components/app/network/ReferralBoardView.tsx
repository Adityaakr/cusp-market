"use client";

/** Referrals leaderboard: providers whose invites counted, and the operator queue those invites give priority in. */
import Link from "next/link";
import type { ReactNode } from "react";
import type { Query } from "../api";
import { addr, microUsdc, num, score, tokens } from "@/lib/cusp/format";
import { rewardMoney } from "@/lib/cusp/referrals";
import { useQuery } from "../api";
import { Empty, ErrorNote, MiniLink, PageHeader, Panel, Skeleton, SourceTag, StatusTag, ui } from "../ui";
import pages from "../pages.module.css";

function Rows<T>({ q, empty, children }: { q: Query<{ data: T[] }>; empty: ReactNode; children: (rows: T[]) => ReactNode }) {
  if (q.data?.data.length) return <div className={ui.fit}>{children(q.data.data)}</div>;
  return <div style={{ padding: 16 }}>{q.error ? <ErrorNote error={q.error} onRetry={q.reload} /> : q.data ? empty : <Skeleton h={60} />}</div>;
}

const Name = ({ provider, name }: { provider: string; name: string | null }) => (
  <Link className={ui.rowLink} href={`/app/providers/${provider}`}>
    <span className={ui.cellStack}>
      <span>{name ?? addr(provider, 6)}</span>
      <span className={`${ui.cellSub} ${ui.mono}`}>{addr(provider, 6)}</span>
    </span>
  </Link>
);

export function ReferralBoardView() {
  const board = useQuery((a) => a.recruiters(), [], { refreshMs: 60_000 });
  const queue = useQuery((a) => a.operatorQueue(), [], { refreshMs: 60_000 });
  const program = useQuery((a) => a.referralProgram(), []).data;
  return (
    <>
      <PageHeader
        eyebrow="network"
        title="Referrals leaderboard"
        tag={<SourceTag source={board.source} />}
        description="Providers who brought other providers to CUSP. An invite counts once that provider has finished probation and served real buyers."
        actions={<MiniLink href="/app/provider/referrals">How referrals pay</MiniLink>}
      />
      <section className={pages.section}>
        <Panel title="Recruiters" subtitle="Ranked by invites that counted, then by the checked tokens those providers served to independent buyers." flush>
          <Rows q={board} empty={<Empty title="No invite has counted yet">The first provider whose invite counts takes first place.</Empty>}>
            {(rows) => (
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Rank</th>
                    <th>Provider</th>
                    <th className={ui.num}>Counted</th>
                    <th className={ui.num}>Joined</th>
                    <th className={ui.num}>Tokens served by invites</th>
                    <th className={ui.num}>Paid</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.provider}>
                      <td data-label="Rank">{num(r.rank)}</td>
                      <td data-label="Provider" data-wide>
                        <Name provider={r.provider} name={r.name} />
                      </td>
                      <td data-label="Counted" className={ui.num}>{num(r.counted)}</td>
                      <td data-label="Joined" className={ui.num}>{num(r.joined)}</td>
                      <td data-label="Tokens served by invites" className={ui.num}>{tokens(r.tokens)}</td>
                      <td data-label="Paid" className={ui.num}>{program ? rewardMoney(r.paid_micro, program) : microUsdc(r.paid_micro)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Rows>
        </Panel>
      </section>
      <section className={pages.section}>
        <Panel id="queue" title="Operator queue" subtitle="The order CUSP looks at independent providers when it admits invited operators: those with a counted invite first, then by status, score and stake. Nobody is admitted automatically." flush>
          <Rows q={queue} empty={<Empty title="No independent provider is registered yet" action={<MiniLink href="/app/provider">Become a provider</MiniLink>} />}>
            {(rows) => (
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Place</th>
                    <th>Provider</th>
                    <th>Priority</th>
                    <th>Status</th>
                    <th className={ui.num}>Score</th>
                    <th className={ui.num}>Models</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.provider}>
                      <td data-label="Place">{num(r.place)}</td>
                      <td data-label="Provider" data-wide>
                        <Name provider={r.provider} name={r.name} />
                      </td>
                      <td data-label="Priority">{r.priority ? <StatusTag status="registered" label={`${num(r.counted)} counted`} /> : <span className={ui.muted}>None</span>}</td>
                      <td data-label="Status">
                        <StatusTag status={r.status} />
                      </td>
                      <td data-label="Score" className={ui.num}>{r.score_bps == null ? "—" : score(r.score_bps)}</td>
                      <td data-label="Models" className={ui.num}>{num(r.models.length)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Rows>
        </Panel>
      </section>
    </>
  );
}
