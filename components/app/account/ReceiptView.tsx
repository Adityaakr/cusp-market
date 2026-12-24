"use client";

/** One request's receipt (`GET /v1/generation?id=`): checked in this browser, with its anchor proof and audit. */
import { ApiError } from "@/lib/cusp/api";
import { dateTime, microUsdc, ms } from "@/lib/cusp/format";
import { useQuery } from "../api";
import { ReceiptCard } from "../receipt/ReceiptCard";
import { Empty, ErrorNote, KV, MiniLink, PageHeader, Panel, Skeleton, SourceTag, StatusTag, TimingRuler, ui } from "../ui";
import pages from "../pages.module.css";
import { useRouteId } from "../useRouteId";

export function ReceiptView() {
  const { id, ready } = useRouteId();
  const g = useQuery((a) => a.generation(id ?? ""), [id], { enabled: !!id });
  if (!ready) return <Skeleton h={240} />;
  if (!id) return <Empty title="No request id in this address" action={<MiniLink href="/app/activity">Activity</MiniLink>} />;
  if (g.error) {
    if (g.error instanceof ApiError && g.error.status === 404) {
      return (
        <Empty title="No request with this id" action={<MiniLink href="/app/activity">Activity</MiniLink>}>
          <span className={ui.mono}>{id}</span> is not known to {g.source === "sample" ? "the sample data" : "the gateway"}.
        </Empty>
      );
    }
    return <ErrorNote error={g.error} onRetry={g.reload} />;
  }
  const d = g.data;
  return (
    <>
      <PageHeader eyebrow="receipt" title={d ? d.model : <Skeleton w={200} h={28} />} tag={<SourceTag source={g.source} />} description={<span className={ui.mono}>{id}</span>} actions={<MiniLink href="/app/activity">All activity</MiniLink>} />
      {!d ? (
        <Skeleton h={300} />
      ) : (
        <>
        {d.ttft_ms != null || d.latency_ms != null ? (
          <section className={pages.section}>
            <Panel title="Split times" subtitle="From the node receiving the request, as the node signed them.">
              <TimingRuler
                label="Split times"
                marks={[
                  ...(d.receipt?.receipt.queueMs != null ? [{ at: d.receipt.receipt.queueMs, label: "queue" }] : []),
                  ...(d.receipt?.receipt.queueMs != null && d.receipt?.receipt.prefillMs != null ? [{ at: d.receipt.receipt.queueMs + d.receipt.receipt.prefillMs, label: "prompt read" }] : []),
                  ...(d.ttft_ms != null ? [{ at: d.ttft_ms, label: "first token" }] : []),
                  ...(d.latency_ms != null ? [{ at: d.latency_ms, label: "done", finish: true }] : []),
                ]}
              />
            </Panel>
          </section>
        ) : null}
        <section className={pages.section}>
          <div className={pages.twoColWide}>
            {d.receipt ? (
              <ReceiptCard receipt={d.receipt} countersignature={d.countersignature} tier={d.tier} costMicro={d.cost_micro} anchor={d.anchor} expect={{ model: d.model, requestId: d.id, provider: d.provider ?? undefined }} sample={g.source === "sample"} />
            ) : (
              <Panel title="Receipt">
                <Empty title="This request has no receipt">It did not complete, so no node signed for it and nothing was billed.</Empty>
              </Panel>
            )}
            <div className={pages.col}>
              <Panel title="Request">
                <KV
                  rows={[
                    ["Status", <StatusTag key="s" status={d.status === "ok" ? "ok" : "error"} label={d.status} />],
                    ["When", dateTime(d.created_at)],
                    ["Cost", microUsdc(d.cost_micro)],
                    ["Tokens", `${d.usage.prompt_tokens ?? "—"} in, ${d.usage.completion_tokens ?? "—"} out`],
                    ["First token / total", `${ms(d.ttft_ms)} / ${ms(d.latency_ms)}`],
                  ]}
                />
              </Panel>
              <Panel title="Anchored on chain" subtitle="Each hour the gateway posts a Merkle root of that hour's receipts to Solana. The proof places this receipt under that root.">
                {d.anchor ? (
                  <KV
                    rows={[
                      ["Hour", dateTime(d.anchor.epoch * 3_600_000)],
                      ["Root", <span key="r" className={ui.mono}>{d.anchor.root.slice(0, 16)}…</span>],
                      ["Proof", `${d.anchor.proof.length} hashes`],
                      ["Posted", d.anchor.posted_at ? dateTime(d.anchor.posted_at) : d.anchor.signature ? <span key="p" className={ui.mono}>tx {d.anchor.signature.slice(0, 12)}…</span> : "Not yet"],
                    ]}
                  />
                ) : (
                  <p className={pages.fine}>Not anchored yet. Receipts are anchored after the hour they were signed in closes.</p>
                )}
              </Panel>
              <Panel title="Audit">
                {d.audit ? (
                  <KV
                    rows={[
                      ["Check", d.audit.kind],
                      ["Result", <StatusTag key="a" status={d.audit.ok ? "ok" : "error"} label={d.audit.ok ? "passed" : "failed"} />],
                      ["Detail", d.audit.detail],
                    ]}
                  />
                ) : (
                  <p className={pages.fine}>No later check has looked at this request. Most are never sampled; the tier says what was checked for the endpoint.</p>
                )}
              </Panel>
            </div>
          </div>
        </section>
        </>
      )}
    </>
  );
}
