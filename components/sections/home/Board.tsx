"use client";

/**
 * Live results: every live endpoint on CUSP, ranked like a timing sheet. Choose what the router sorts by (score, price,
 * first token or throughput, the provider.sort field) and set a price cap and a minimum tier; endpoints that do not fit
 * drop below the line with the reason the router would give. Places, gaps to the leader, mono figures with tabular
 * digits. All data comes from GET /v1/models/{id}/endpoints; nothing is sampled or invented.
 */
import { useMemo, useState } from "react";
import { tierInfo, TIERS } from "@/lib/cusp/tiers";
import { fmtPrice, useGateway, type LiveEndpoint } from "./useGateway";
import styles from "./Board.module.css";

type Sort = "score" | "price" | "latency" | "throughput";
const SORTS: { id: Sort; label: string }[] = [
  { id: "score", label: "Score" },
  { id: "price", label: "Price" },
  { id: "latency", label: "First token" },
  { id: "throughput", label: "Throughput" },
];
const CAPS = [null, 1, 0.5, 0.25, 0.1] as const;
const MIN_TIERS = TIERS.filter((t) => t.tier !== "upstream-attested");

const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;
const short = (k: string) => (k.length > 10 ? `${k.slice(0, 4)}…${k.slice(-4)}` : k);

function metric(e: LiveEndpoint, s: Sort): number | null {
  if (s === "score") return e.scoreBps;
  if (s === "price") return e.priceOut;
  if (s === "latency") return e.ttftMs;
  return e.tps;
}

function gap(e: LiveEndpoint, lead: LiveEndpoint, s: Sort): string {
  const a = metric(e, s);
  const b = metric(lead, s);
  if (e === lead) return "Leader";
  if (a === null || b === null) return "–";
  const d = Math.abs(a - b);
  if (s === "score") return `−${(d / 100).toFixed(2)}`;
  if (s === "price") return `+$${d.toFixed(3)}`;
  if (s === "latency") return `+${Math.round(d)} ms`;
  return `−${Math.round(d)} t/s`;
}

export function Board() {
  const live = useGateway();
  const [sort, setSort] = useState<Sort>("score");
  const [cap, setCap] = useState<number | null>(null);
  const [minTier, setMinTier] = useState("signed");

  const { ranked, dropped } = useMemo(() => {
    const min = tierInfo(minTier).rank;
    const fits: LiveEndpoint[] = [];
    const out: { e: LiveEndpoint; why: string }[] = [];
    for (const e of live.endpoints) {
      if (!e.connected) out.push({ e, why: "Node offline" });
      else if (cap !== null && (e.priceOut ?? Infinity) > cap) out.push({ e, why: `Over the $${cap} cap` });
      else if (tierInfo(e.tier).rank < min) out.push({ e, why: `Below ${tierInfo(minTier).label}` });
      else fits.push(e);
    }
    const dir = sort === "price" || sort === "latency" ? 1 : -1;
    fits.sort((a, b) => dir * ((metric(a, sort) ?? (dir > 0 ? Infinity : -Infinity)) - (metric(b, sort) ?? (dir > 0 ? Infinity : -Infinity))));
    return { ranked: fits, dropped: out };
  }, [live.endpoints, sort, cap, minTier]);

  const idle = live.models.filter((m) => m.endpoints === 0);
  const lead = ranked[0];

  return (
    <div className={styles.board}>
      <div className={styles.controls}>
        <div className={styles.control}>
          <span className={styles.controlLabel} id="board-sort">
            Route by
          </span>
          <div className={styles.segmented} role="radiogroup" aria-labelledby="board-sort">
            {SORTS.map((s) => (
              <button key={s.id} type="button" role="radio" aria-checked={sort === s.id} onClick={() => setSort(s.id)}>
                {s.label}
              </button>
            ))}
          </div>
        </div>
        <label className={styles.control}>
          <span className={styles.controlLabel}>Max price, output</span>
          <select value={cap ?? ""} onChange={(e) => setCap(e.target.value === "" ? null : Number(e.target.value))}>
            {CAPS.map((c) => (
              <option key={String(c)} value={c ?? ""}>
                {c === null ? "Any price" : `$${c.toFixed(2)} per 1M`}
              </option>
            ))}
          </select>
        </label>
        <label className={styles.control}>
          <span className={styles.controlLabel}>Minimum tier</span>
          <select value={minTier} onChange={(e) => setMinTier(e.target.value)}>
            {MIN_TIERS.map((t) => (
              <option key={t.tier} value={t.tier}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <code className={styles.request} aria-label="The same rules as a provider object">
          {`provider: { sort: "${sort === "score" ? "score" : sort}"${cap !== null ? `, max_price: { completion: ${cap} }` : ""}, min_tier: "${minTier}" }`}
        </code>
      </div>

      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">Pl.</th>
              <th scope="col">Provider</th>
              <th scope="col">Model</th>
              <th scope="col">Tier</th>
              <th scope="col" className={styles.num}>
                In / out per 1M
              </th>
              <th scope="col" className={styles.timeCol}>
                First token, p50
              </th>
              <th scope="col" className={styles.num}>
                Decode
              </th>
              <th scope="col" className={styles.num}>
                Score
              </th>
              <th scope="col" className={styles.num}>
                Gap
              </th>
            </tr>
          </thead>
          <tbody>
            {live.state === "loading"
              ? [0, 1].map((i) => (
                  <tr key={i} className={styles.skeleton} aria-hidden="true">
                    <td colSpan={9}>
                      <span />
                    </td>
                  </tr>
                ))
              : null}
            {live.state === "error" ? (
              <tr>
                <td colSpan={9} className={styles.empty}>
                  The gateway did not answer. The board fills in as soon as it does; the <a href="/status">status page</a> shows
                  the latest it knows.
                </td>
              </tr>
            ) : null}
            {live.state === "ready" && ranked.length === 0 ? (
              <tr>
                <td colSpan={9} className={styles.empty}>
                  No live endpoint fits these rules. A real request with them would answer 503 and say why each candidate
                  was dropped.
                </td>
              </tr>
            ) : null}
            {ranked.map((e, i) => (
              <tr key={e.model + e.node} data-lead={i === 0 || undefined}>
                <td className={styles.place}>{ordinal(i + 1)}</td>
                <td>
                  <span className={styles.provider}>{e.name}</span>
                  <span className={styles.key}>{short(e.node)}</span>
                </td>
                <td className={styles.model}>{e.model}</td>
                <td>
                  <span className={styles.tier}>{tierInfo(e.tier).label}</span>
                </td>
                <td className={styles.num}>
                  {fmtPrice(e.priceIn)} / {fmtPrice(e.priceOut)}
                </td>
                <td className={styles.timeCol}>
                  <span className={styles.timeBar} aria-hidden="true">
                    <span style={{ width: `${Math.min(100, ((e.ttftMs ?? 0) / 1000) * 100)}%` }} />
                  </span>
                  <span className={styles.timeVal}>{e.ttftMs === null ? "–" : `${e.ttftMs} ms`}</span>
                </td>
                <td className={styles.num}>{e.tps === null ? "–" : `${Math.round(e.tps)} t/s`}</td>
                <td className={styles.num}>{e.scoreBps === null ? "–" : (e.scoreBps / 100).toFixed(2)}</td>
                <td className={`${styles.num} ${styles.gap}`}>{lead ? gap(e, lead, sort) : "–"}</td>
              </tr>
            ))}
            {dropped.length > 0 ? (
              <tr className={styles.line} aria-hidden="true">
                <td colSpan={9}>Dropped by these rules</td>
              </tr>
            ) : null}
            {dropped.map(({ e, why }) => (
              <tr key={e.model + e.node} className={styles.out}>
                <td className={styles.place}>Out</td>
                <td>
                  <span className={styles.provider}>{e.name}</span>
                  <span className={styles.key}>{short(e.node)}</span>
                </td>
                <td className={styles.model}>{e.model}</td>
                <td colSpan={6} className={styles.why}>
                  {why}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={styles.foot}>
        Prices are what you pay: the provider’s posted price plus 2% for CUSP and 1% for the model’s developers, in USDC.
        {idle.length > 0 ? ` No endpoint online right now for ${idle.map((m) => m.id).join(", ")}.` : ""} Scores run 0 to
        100 from canaries, token recounts, latency and throughput.
      </p>
    </div>
  );
}
