"use client";

/**
 * A receipt to inspect from the overview: your latest real one when you are signed in and have made a request,
 * otherwise a recorded example, labelled as one. The card checks it in this browser either way.
 */
import type { ApiGeneration } from "@/lib/cusp/api-types";
import * as fx from "@/lib/cusp/fixtures";
import { useApi, useQuery } from "../api";
import { ReceiptCard } from "../receipt/ReceiptCard";
import { MiniLink, Panel, Skeleton } from "../ui";

const EXAMPLE: ApiGeneration | undefined = Object.values(fx.generations).find((g) => g.receipt);

export function ReceiptPreview() {
  const { session, api } = useApi();
  const live = api.source === "live" && !!session;
  const latest = useQuery(
    async (a) => {
      const rows = await a.usage(session?.token ?? null, { limit: 10 });
      const id = rows.data.find((u) => u.receipt_hash)?.id;
      if (!id) return { data: null, source: rows.source };
      return a.generation(id);
    },
    [session?.token],
    { enabled: live },
  );

  if (live && latest.loading && latest.data === undefined) {
    return (
      <Panel title="Your latest receipt">
        <Skeleton h={180} />
      </Panel>
    );
  }
  const g = live && latest.data ? latest.data : EXAMPLE;
  if (!g?.receipt) return null;
  const mine = g !== EXAMPLE;
  return (
    <div>
      <ReceiptCard
        title={mine ? "Your latest receipt" : "An example receipt"}
        receipt={g.receipt}
        countersignature={g.countersignature}
        tier={g.tier}
        costMicro={g.cost_micro}
        anchor={g.anchor}
        expect={{ model: g.model, requestId: g.id, provider: g.provider ?? undefined }}
        sample={!mine}
        compact
      />
      <p style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 12, color: "var(--ink-3)" }}>
        {mine ? "Checked in this browser just now." : "A recorded answer, checked in this browser. Make a request to see your own."}
        <MiniLink href={mine ? `/app/receipts/${g.id}` : "/app/models#tiers"}>{mine ? "Every check" : "What each tier proves"}</MiniLink>
      </p>
    </div>
  );
}
