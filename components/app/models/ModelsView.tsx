"use client";

/**
 * Models catalogue (/app/models, market research S1). The launch catalogue's reference list prices are real,
 * sourced and dated; everything about CUSP supply (providers, auctions, clearing prices) comes from the current
 * data source. In chain mode, models registered on the network but outside the catalogue (the local stack's
 * labeled stub models) get their own table.
 */
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import type { Block, ModelUsage } from "@/lib/cusp";
import { countdown, price, tokens } from "@/lib/cusp/format";
import { MODELS, isStubModel, modelInfo, type ModelInfo } from "@/lib/cusp/models";
import { useState } from "react";
import { useCusp, useCuspQuery, useNow } from "../cusp";
import { Input, MiniLink, Note, PageHeader, Panel, SectionHead, Segmented, Skeleton, cx, ui } from "../ui";
import pages from "../pages.module.css";
import styles from "./Models.module.css";

type Supply = {
  providers: number;
  delivering: number;
  nextAuction: Block | null;
  lastClear: number | null;
};

function supplyFor(model: string, blocks: Block[]): Supply {
  const mine = blocks.filter((b) => b.model === model);
  const open = mine.filter((b) => b.status === "commit" || b.status === "reveal").sort((a, b) => a.commitEndsAt - b.commitEndsAt);
  const cleared = mine.filter((b) => b.clearingPrice != null).sort((a, b) => b.revealEndsAt - a.revealEndsAt);
  return {
    providers: new Set(mine.map((b) => b.providerId)).size,
    delivering: mine.filter((b) => b.status === "delivering").length,
    nextAuction: open[0] ?? null,
    lastClear: cleared[0]?.clearingPrice ?? null,
  };
}

const perM = (n: number | null) => (n == null ? "—" : `$${n < 0.1 ? n.toFixed(3) : n.toFixed(2)}`);

type Sort = "volume" | "output" | "providers" | "soonest";
const SORTS: { value: Sort; label: string }[] = [
  { value: "volume", label: "Most used" },
  { value: "output", label: "Lowest output price" },
  { value: "providers", label: "Most providers" },
  { value: "soonest", label: "Auction soonest" },
];

export function ModelsView() {
  const { client } = useCusp();
  const now = useNow(5000);
  const blocks = useCuspQuery((c) => c.listBlocks(), []);
  const usage = useCuspQuery((c) => c.listModelUsage(), []);
  const chain = client?.mode === "chain";
  const extra = (usage.data ?? []).filter((u) => !MODELS.some((m) => m.name === u.model));
  const [sort, setSort] = useState<Sort>("volume");
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const rows = MODELS.filter((m) => !q || `${m.name} ${m.developer} ${m.licence}`.toLowerCase().includes(q))
    .map((m) => ({ m, s: supplyFor(m.name, blocks.data ?? []) }))
    .sort((a, b) => {
      if (sort === "output") return (a.m.reference?.output ?? Infinity) - (b.m.reference?.output ?? Infinity);
      if (sort === "providers") return b.s.providers - a.s.providers;
      if (sort === "soonest") return (a.s.nextAuction?.commitEndsAt ?? Infinity) - (b.s.nextAuction?.commitEndsAt ?? Infinity);
      return 0;
    });

  return (
    <>
      <PageHeader
        eyebrow="models"
        title="Reserve the models that carry the volume"
        description="The launch catalogue: the open-weight models that carried the most tokens in December 2026, plus one the big clouds dropped. Reference prices are other providers' public list prices, sourced and dated; CUSP supply comes from bonded providers on this network."
      />

      <SectionHead
        title="Launch catalogue"
        aside="Reference prices are public list prices elsewhere, per 1M tokens. Not a CUSP quote."
        actions={<Segmented label="Sort models" value={sort} onChange={setSort} options={SORTS} />}
      />
      <div className={styles.filter}>
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter by model, maker or licence" aria-label="Filter models" type="search" />
      </div>
      <Panel flush>
        {!blocks.data ? (
          <div style={{ padding: 24 }}>
            <Skeleton h={280} />
          </div>
        ) : rows.length === 0 ? (
          <p className={styles.none}>No model matches &ldquo;{query}&rdquo;.</p>
        ) : (
          <div className={ui.tableWrap}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>Model</th>
                  <th className={cx(ui.num, styles.wide)}>Input</th>
                  <th className={cx(ui.num, styles.wide)}>Cached</th>
                  <th className={ui.num}>Output</th>
                  <th className={cx(ui.num, styles.wide)}>Providers</th>
                  <th className={cx(ui.num, styles.wide)}>Last clearing</th>
                  <th>Next auction</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ m, s: sup }) => (
                  <CatalogRow key={m.name} m={m} s={sup} now={now} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {chain && extra.length > 0 ? (
        <div className={pages.section}>
          <div>
            <Panel title="Also registered on this network" subtitle="Models in the on-chain registry that are not in the launch catalogue." flush>
              <div className={ui.tableWrap}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>Model</th>
                      <th className={ui.num}>Bonded providers</th>
                      <th className={ui.num}>Tokens delivered</th>
                      <th>Next auction</th>
                    </tr>
                  </thead>
                  <tbody>
                    {extra.map((u) => (
                      <ExtraRow key={u.model} u={u} s={supplyFor(u.model, blocks.data ?? [])} now={now} />
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          </div>
        </div>
      ) : null}

      <div className={pages.section}>
        <Note>
          Prices: Together AI&apos;s and DeepInfra&apos;s public pricing pages, read on 2026-12-12. Usage ranks: OpenRouter&apos;s public rankings, week to 2026-12-10. Model names and
          licences: the Hugging Face API. Nemotron 3 Ultra had no paid list price on the providers checked.
        </Note>
      </div>
    </>
  );
}

function CatalogRow({ m, s, now }: { m: ModelInfo; s: Supply; now: number }) {
  const ref = m.reference;
  return (
    <tr>
      <td>
        <div className={ui.cellStack}>
          <span className={ui.strong}>
            <span className={pages.dot} style={{ background: m.color, marginRight: 8 }} />
            {m.name}{" "}
            {m.status === "retired-elsewhere" ? (
              <Badge variant="tag" tone="yellow" mono>
                retired elsewhere
              </Badge>
            ) : null}
          </span>
          <span className={ui.cellSub}>
            {m.developer} · <span className={ui.mono}>{m.licence}</span>
            {ref ? (
              <span className={styles.wide}>
                {" "}
                · {ref.source}
                {ref.precision ? `, ${ref.precision}` : ""}
              </span>
            ) : null}
          </span>
          <span className={cx(ui.cellSub, styles.note)}>{m.note}</span>
        </div>
      </td>
      {ref ? (
        <>
          <td className={cx(ui.num, styles.wide)}>{perM(ref.input)}</td>
          <td className={cx(ui.num, ui.muted, styles.wide)}>{perM(ref.cachedInput)}</td>
          <td className={ui.num}>{perM(ref.output)}</td>
        </>
      ) : (
        <>
          <td className={cx(ui.num, ui.muted, styles.wide)}>—</td>
          <td className={cx(ui.num, ui.muted, styles.wide)}>—</td>
          <td className={cx(ui.num, ui.muted)}>none listed</td>
        </>
      )}
      <td className={cx(ui.num, styles.wide)}>{s.providers ? s.providers : <span className={ui.muted}>none yet</span>}</td>
      <td className={cx(ui.num, styles.wide)}>{s.lastClear != null ? price(s.lastClear) : <span className={ui.muted}>—</span>}</td>
      <td>
        <NextAuction s={s} now={now} />
      </td>
    </tr>
  );
}

function ExtraRow({ u, s, now }: { u: ModelUsage; s: Supply; now: number }) {
  return (
    <tr>
      <td>
        <span className={ui.strong}>
          <span className={pages.dot} style={{ background: modelInfo(u.model).color, marginRight: 8 }} />
          {u.model}
        </span>{" "}
        {isStubModel(u.model) ? (
          <Badge variant="tag" tone="neutral" mono>
            stub model
          </Badge>
        ) : null}
      </td>
      <td className={ui.num}>{s.providers}</td>
      <td className={ui.num}>{tokens(u.tokensRedeemed)}</td>
      <td>
        <NextAuction s={s} now={now} />
      </td>
    </tr>
  );
}

function NextAuction({ s, now }: { s: Supply; now: number }) {
  if (s.nextAuction) {
    const b = s.nextAuction;
    return (
      <div className={styles.next}>
        <MiniLink solid={b.status === "commit"} href={`/app/blocks/${b.id}`}>
          {b.status === "commit" ? "Bid" : "Reveal"} →
        </MiniLink>
        <span className={cx(ui.cellSub, styles.nextSub)}>{b.status === "commit" ? `closes in ${countdown(b.commitEndsAt, now)}` : `${countdown(b.revealEndsAt, now)} left`}</span>
      </div>
    );
  }
  if (s.delivering) return <span className={cx(ui.muted, styles.nextIdle)}>{s.delivering} block{s.delivering === 1 ? "" : "s"} delivering</span>;
  return <span className={cx(ui.muted, styles.nextIdle)}>no block listed</span>;
}
