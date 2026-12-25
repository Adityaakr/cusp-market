"use client";

/** Activity: every request the account made, with model, provider, tokens, cost, speed and its receipt. */
import Link from "next/link";
import { useMemo, useState } from "react";
import type { ApiUsageRow } from "@/lib/cusp/api-types";
import { addr, microUsdc, ms, num, agoTime, tokens } from "@/lib/cusp/format";
import { Updated, useApi, useNow, useQuery } from "../api";
import { SignInGate } from "../SignInGate";
import { cx, Empty, ErrorNote, MiniButton, MiniLink, PageHeader, Panel, Skeleton, SourceTag, Stat, StatGrid, StatusTag, TierTag, ui } from "../ui";
import pages from "../pages.module.css";

const PAGE = 50;

export function ActivityView() {
  const { api } = useApi();
  return (
    <>
      <PageHeader eyebrow="developer" title="Activity" tag={<SourceTag source={api.source} />} description="Every request your account made. Open one to see its signed receipt, checked in your browser." />
      <SignInGate title="Sign in to see your activity" body="Activity belongs to your account. Sign in with your wallet to see it.">
        <ActivityBody />
      </SignInGate>
    </>
  );
}

function ActivityBody() {
  const { session } = useApi();
  const [before, setBefore] = useState<number | undefined>(undefined);
  const [older, setOlder] = useState<ApiUsageRow[]>([]);
  const usage = useQuery((a) => a.usage(session?.token ?? null, { limit: PAGE, before }), [session?.token, before], { refreshMs: before ? undefined : 5_000, keepPrevious: true });
  const now = useNow(30_000);
  const rows = useMemo(() => {
    const seen = new Set<string>();
    return [...(before ? older : []), ...(usage.data ?? [])].filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
  }, [usage.data, older, before]);
  const ok = rows.filter((r) => r.status === "ok");
  const spent = ok.reduce((s, r) => s + Number(r.billed_micro), 0);
  const toks = ok.reduce((s, r) => s + (r.prompt_tokens ?? 0) + (r.completion_tokens ?? 0), 0);

  const byModel = useMemo(() => {
    const sums = new Map<string, { n: number; toks: number; micro: number }>();
    for (const r of rows) {
      if (r.status !== "ok") continue;
      const s = sums.get(r.model) ?? { n: 0, toks: 0, micro: 0 };
      sums.set(r.model, { n: s.n + 1, toks: s.toks + (r.prompt_tokens ?? 0) + (r.completion_tokens ?? 0), micro: s.micro + Number(r.billed_micro) });
    }
    return [...sums].sort((a, b) => b[1].micro - a[1].micro);
  }, [rows]);

  return (
    <>
      <section className={pages.section}>
        <StatGrid cols={3}>
          <Stat label="Requests shown" value={usage.data ? num(rows.length) : null} hint={usage.data ? `${num(ok.length)} answered` : undefined} />
          <Stat label="Tokens" value={usage.data ? tokens(toks) : null} />
          <Stat label="Spent" value={usage.data ? microUsdc(spent) : null} />
        </StatGrid>
      </section>
      {byModel.length > 1 ? (
        <section className={pages.section}>
          <Panel title="By model" subtitle="The answered requests shown below, highest spend first." flush>
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Model</th>
                    <th className={ui.num}>Requests</th>
                    <th className={ui.num}>Tokens</th>
                    <th className={ui.num}>Spent</th>
                  </tr>
                </thead>
                <tbody>
                  {byModel.map(([model, s]) => (
                    <tr key={model}>
                      <td>{model}</td>
                      <td className={ui.num}>{num(s.n)}</td>
                      <td className={ui.num}>{tokens(s.toks)}</td>
                      <td className={ui.num}>{microUsdc(s.micro)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </section>
      ) : null}
      <section className={pages.section}>
        <Panel title="Requests" actions={before ? undefined : <span className={pages.fine}><Updated q={usage} /></span>} flush>
          {usage.error ? (
            <div style={{ padding: 16 }}>
              <ErrorNote error={usage.error} onRetry={usage.reload} />
            </div>
          ) : !usage.data && rows.length === 0 ? (
            <div style={{ padding: 16, display: "grid", gap: 10 }}>
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} h={18} />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <div style={{ padding: 16 }}>
              <Empty title="No requests yet" action={<MiniLink href="/app/playground" solid>Send one from the playground</MiniLink>}>
                Requests from the playground, your keys and your agents all show here.
              </Empty>
            </div>
          ) : (
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Model</th>
                    <th className={ui.hidePhone}>Provider</th>
                    <th className={cx(ui.num, ui.hidePhone)}>Tokens in / out</th>
                    <th className={ui.num}>Cost</th>
                    <th className={cx(ui.num, ui.hidePhone)}>Speed</th>
                    <th>Receipt</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((u) => (
                    <tr key={u.id}>
                      <td className={ui.muted} title={new Date(u.created_at).toISOString()}>
                        {agoTime(u.created_at, now)}
                      </td>
                      <td>
                        <Link className={ui.rowLink} href={`/app/models/${u.model}`}>
                          {u.model}
                        </Link>
                      </td>
                      <td className={ui.hidePhone}>{u.provider ? <Link className={ui.rowLink} href={`/app/providers/${u.provider}`}><span className={ui.mono}>{addr(u.provider, 4)}</span></Link> : <span className={ui.muted}>—</span>}</td>
                      <td className={cx(ui.num, ui.hidePhone)}>{u.prompt_tokens == null ? "—" : `${tokens(u.prompt_tokens)} / ${tokens(u.completion_tokens)}`}</td>
                      <td className={ui.num}>{u.status === "ok" ? microUsdc(u.billed_micro) : <StatusTag status="error" label={u.status} />}</td>
                      <td className={cx(ui.num, ui.hidePhone)}>
                        <span className={ui.cellStack}>
                          <span>{ms(u.latency_ms)}</span>
                          <span className={ui.cellSub}>first token {ms(u.ttft_ms)}</span>
                        </span>
                      </td>
                      <td>
                        {u.receipt_hash ? (
                          <Link href={`/app/receipts/${u.id}`} className={ui.rowLink}>
                            <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                              <TierTag tier={u.tier} link={false} />
                              <span className={ui.cellSub}>View</span>
                            </span>
                          </Link>
                        ) : (
                          <span className={ui.muted}>{u.error ?? "—"}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {usage.data && usage.data.length === PAGE ? (
            <div style={{ padding: 16 }}>
              <MiniButton
                onClick={() => {
                  setOlder(rows);
                  setBefore(rows[rows.length - 1]!.created_at);
                }}
              >
                Older requests
              </MiniButton>
            </div>
          ) : null}
        </Panel>
      </section>
    </>
  );
}
