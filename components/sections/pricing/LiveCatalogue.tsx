"use client";

/**
 * Live catalogue under the pricing cards: every catalogue model with its live endpoint count, its cheapest price
 * (fees included) and the tiers its endpoints hold, read from `${apiBase}/v1/models` in the browser. When the API
 * cannot be reached the table says so; no number here is filled in by the site.
 */
import { useEffect, useState } from "react";
import { apiBase } from "@/lib/site";
import styles from "./LiveCatalogue.module.css";

type Model = {
  id: string;
  name: string;
  context_length: number;
  cusp: { endpoints: number; pricing: { prompt: string | null; completion: string | null }; tiers: string[] };
};

const price = (v: string | null) => (v === null ? "—" : `$${Number(v).toFixed(Number(v) < 1 ? 3 : 2)}`);

export function LiveCatalogue() {
  const [models, setModels] = useState<Model[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch(`${apiBase}/v1/models`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: { data: Model[] }) => {
        if (alive) setModels(j.data);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className={styles.wrap}>
      <div className={styles.head}>
        <p className={styles.title}>Live on CUSP now</p>
        <a className={styles.source} href={`${apiBase}/v1/models`}>
          GET /v1/models
        </a>
      </div>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Model</th>
              <th>Context</th>
              <th>Live endpoints</th>
              <th>Input / 1M</th>
              <th>Output / 1M</th>
              <th>Tiers</th>
            </tr>
          </thead>
          <tbody>
            {failed ? (
              <tr>
                <td colSpan={6} className={styles.empty}>
                  The catalogue could not be loaded right now.
                </td>
              </tr>
            ) : !models ? (
              <tr>
                <td colSpan={6} className={styles.empty}>
                  Loading the catalogue…
                </td>
              </tr>
            ) : (
              models.map((m) => (
                <tr key={m.id}>
                  <td>
                    <span className={styles.name}>{m.name}</span>
                    <code className={styles.id}>{m.id}</code>
                  </td>
                  <td>{Math.round(m.context_length / 1024)}K</td>
                  <td>
                    <span className={`${styles.count} ${m.cusp.endpoints > 0 ? styles.live : ""}`}>{m.cusp.endpoints}</span>
                  </td>
                  <td>{price(m.cusp.pricing.prompt)}</td>
                  <td>{price(m.cusp.pricing.completion)}</td>
                  <td>{m.cusp.tiers.length ? m.cusp.tiers.join(", ") : "—"}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <p className={styles.note}>Cheapest live endpoint per model, in USDC with the 3% fees included.</p>
    </div>
  );
}
