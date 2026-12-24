"use client";

/**
 * What a workload costs at the live prices: pick a request shape and see 1,000 requests on each live model, with a
 * bar against the dearest. Arithmetic on the gateway's own prices, nothing assumed beyond the token counts shown.
 */
import { useState } from "react";
import { useGateway } from "@/components/sections/home/useGateway";
import { catalogueRows, GatewayError, StateWord } from "./LiveCatalogue";
import styles from "./Developers.module.css";

const SHAPES = [
  { id: "chat", label: "Chat reply", tokensIn: 500, tokensOut: 250 },
  { id: "rag", label: "Answer from documents", tokensIn: 6000, tokensOut: 400 },
  { id: "extract", label: "Extract fields", tokensIn: 1500, tokensOut: 100 },
  { id: "agent", label: "Agent step", tokensIn: 12000, tokensOut: 800 },
] as const;

const REQUESTS = 1000;
const money = (v: number) => `$${v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`;

export function CostTable() {
  const live = useGateway();
  const [shape, setShape] = useState<(typeof SHAPES)[number]>(SHAPES[0]);
  const rows = catalogueRows(live)
    .flatMap((m) => (m.best && m.best.priceIn !== null && m.best.priceOut !== null ? [{ id: m.id, name: m.name, cost: ((shape.tokensIn * m.best.priceIn + shape.tokensOut * m.best.priceOut) / 1e6) * REQUESTS }] : []))
    .sort((a, b) => a.cost - b.cost);
  const top = Math.max(...rows.map((r) => r.cost), 0);
  return (
    <section className={styles.panel} aria-label="Cost of a workload">
      <header className={styles.panelHead}>
        <span>1,000 requests, USDC</span>
        <StateWord live={live} />
      </header>
      <div className={styles.choices} role="group" aria-label="Request shape">
        {SHAPES.map((s) => (
          <button key={s.id} type="button" className={styles.choice} aria-pressed={s.id === shape.id} onClick={() => setShape(s)}>
            <span>{s.label}</span>
            <small>
              {s.tokensIn.toLocaleString("en-US")} in, {s.tokensOut.toLocaleString("en-US")} out
            </small>
          </button>
        ))}
      </div>
      {live.state === "error" ? (
        <GatewayError />
      ) : live.state === "loading" ? (
        <div className={styles.bars} aria-busy="true">
          {[0, 1].map((i) => (
            <span key={i} className={styles.skeleton} style={{ height: 28 }} />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <div className={styles.state}>
          <p>No model is live right now, so there is no price to multiply.</p>
        </div>
      ) : (
        <ul className={styles.bars} aria-live="polite">
          {rows.map((r) => (
            <li key={r.id}>
              <span className={styles.barName}>{r.name}</span>
              <span className={styles.barTrack} aria-hidden="true">
                <span style={{ width: `${Math.max(2, (r.cost / top) * 100)}%` }} />
              </span>
              <span className={styles.barValue}>{money(r.cost)}</span>
            </li>
          ))}
        </ul>
      )}
      <footer className={styles.panelFoot}>
        <span>Live input and output prices times the tokens above, fees included.</span>
      </footer>
    </section>
  );
}
