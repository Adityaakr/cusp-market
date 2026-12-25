"use client";

/** Status: the gateway's own health report (GET /v1/status), refreshed every 30 seconds. */
import { ms, num, pct } from "@/lib/cusp/format";
import { useQuery } from "../api";
import { ErrorNote, KV, MiniLink, PageHeader, Panel, Skeleton, SourceTag, Stat, StatGrid, StatusTag, ui } from "../ui";
import pages from "../pages.module.css";
import { LastHourRuler } from "./LastHourRuler";

const COMPONENT_LABEL: Record<string, string> = {
  api: "API",
  directory: "Provider directory",
  payments: "Payments",
  anchoring: "On-chain anchoring",
  fee_payers: "Transaction fee balances",
  verifier: "Verifier",
  settler: "Settler",
};

function tone(v: string): "ok" | "error" | "probation" {
  if (/^(ok|operational|up|credits|live)$/i.test(v)) return "ok";
  if (/down|error|fail/i.test(v)) return "error";
  return "probation";
}

export function StatusView() {
  const st = useQuery((a) => a.status(), [], { refreshMs: 30_000 });
  const d = st.data;
  const overall = d?.status ?? null;
  const lh = d?.last_hour;
  // The gateway's median when it reports one; older gateways send only the hour's average, labelled as such.
  const p50 = lh?.ttft_p50_ms ?? null;

  return (
    <>
      <PageHeader
        eyebrow="network"
        title="Status"
        tag={<SourceTag source={st.source} />}
        description="The gateway's own health report, refreshed every 30 seconds."
        actions={<MiniLink href="/app/network">Network</MiniLink>}
      />
      {st.error ? (
        <ErrorNote error={st.error} onRetry={st.reload} />
      ) : (
        <>
          <section className={pages.section}>
            <StatGrid cols={4}>
              <Stat
                label="Overall"
                value={overall ? (overall === "operational" ? "Operational" : overall === "degraded" ? "Degraded" : "Down") : null}
                hint={overall ? <StatusTag status={overall === "operational" ? "ok" : overall === "degraded" ? "probation" : "error"} label={overall} /> : undefined}
              />
              <Stat label="Requests, last hour" value={d ? (lh?.n == null ? "—" : num(lh.n)) : null} hint={lh?.n ? `${pct(lh.ok != null ? lh.ok / lh.n : null)} answered` : undefined} />
              <Stat label={p50 == null && lh?.ttft_ms != null ? "Avg. first token, last hour" : "Median first token, last hour"} value={d ? ms(p50 ?? lh?.ttft_ms ?? null) : null} hint={p50 == null && lh?.ttft_ms != null ? "Average across requests" : "People’s own requests; CUSP’s checks are left out"} />
              <Stat label="Report took" value={d ? ms(d.checked_in_ms) : null} hint="Time the gateway spent checking itself" />
            </StatGrid>
            <LastHourRuler />
          </section>
          <section className={pages.section}>
            <div className={pages.twoColWide}>
              <Panel title="Components">
                {!d ? (
                  <Skeleton h={100} />
                ) : (
                  <KV
                    rows={Object.entries(d.components).map(([k, v]) => [
                      COMPONENT_LABEL[k] ?? k,
                      <StatusTag key={k} status={tone(v)} label={v} />,
                    ])}
                  />
                )}
              </Panel>
              <Panel title="Models" subtitle="Live endpoints per model. A model with none cannot be routed right now." flush>
                {!d ? (
                  <div style={{ padding: 16 }}>
                    <Skeleton h={100} />
                  </div>
                ) : (
                  <div className={ui.tableWrap}>
                    <table className={ui.table}>
                      <thead>
                        <tr>
                          <th>Model</th>
                          <th className={ui.num}>Endpoints</th>
                          <th>State</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.models.map((m) => (
                          <tr key={m.model}>
                            <td>{m.model}</td>
                            <td className={ui.num}>{m.endpoints}</td>
                            <td>
                              <StatusTag status={m.endpoints > 0 ? "ok" : "error"} label={m.endpoints > 0 ? "serving" : "no endpoint"} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            </div>
          </section>
        </>
      )}
    </>
  );
}
