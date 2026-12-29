"use client";

/**
 * Status board: reads `${apiBase}/v1/status` in the browser every 30 s and shows the overall state, each component,
 * live endpoints per model and the last hour of traffic. Nothing here is cached or invented: when the API cannot be
 * reached the board says so.
 */
import { useEffect, useState } from "react";
import { ms, num } from "@/lib/cusp/format";
import type { ApiFirstToken } from "@/lib/cusp/api-types";
import { speedFigure, windowLabel } from "@/lib/cusp/speed";
import { apiBase } from "@/lib/site";
import styles from "./StatusBoard.module.css";

type Status = {
  status: "operational" | "degraded" | "down";
  components: Record<string, string>;
  models: { model: string; endpoints: number }[];
  last_hour: { n: number; ok: number | null; ttft_ms: number | null; ttft_p50_ms?: number | null } | null;
  first_token?: ApiFirstToken;
  checked_in_ms: number;
};

const labels: Record<string, string> = {
  api: "API gateway",
  directory: "Provider directory",
  payments: "Payments",
  anchoring: "Receipt anchoring on Solana",
  fee_payers: "Transaction fee balances",
};

const overall: Record<Status["status"], string> = {
  operational: "Operational",
  degraded: "Degraded: no live endpoints right now",
  down: "Major outage",
};

function tone(value: string): "ok" | "warn" | "bad" {
  if (value === "ok" || value === "operational" || value === "credits") return "ok";
  if (value === "down") return "bad";
  return "warn";
}

/** One figure of the last hour: "1,185 ms" with its unit set smaller, always on one line. */
function Figure({ label, value }: { label: string; value: string }) {
  const [figure, unit] = value.split(" ");
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {figure}
        {unit ? <small> {unit}</small> : null}
      </dd>
    </div>
  );
}

export function StatusBoard() {
  const [data, setData] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`${apiBase}/v1/status`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as Status;
        if (alive) {
          setData(json);
          setError(null);
          setCheckedAt(new Date());
        }
      } catch (e) {
        if (alive) {
          setError(e instanceof Error ? e.message : "unreachable");
          setCheckedAt(new Date());
        }
      }
    };
    load();
    const t = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const state = error ? "bad" : data ? tone(data.status) : "warn";
  const headline = error ? "The API cannot be reached" : data ? overall[data.status] : "Checking…";
  const lh = data?.last_hour;
  const speed = data?.first_token;
  const lead = speedFigure(speed);
  const net = speed?.network;
  const whole = speed?.end_to_end?.p50_ms != null ? speed.end_to_end : null;

  return (
    <div className={styles.board}>
      <div className={`${styles.banner} ${styles[state]}`} role="status" aria-live="polite">
        <span className={styles.state}>{error ? "Unreachable" : data ? (state === "ok" ? "Live" : state === "bad" ? "Down" : "Degraded") : "Checking"}</span>
        <span className={styles.headline}>{headline}</span>
        <span className={styles.meta}>
          {checkedAt ? `Checked ${checkedAt.toLocaleTimeString()}` : ""}
          {error ? ` · ${error}` : ""}
        </span>
      </div>

      <section className={styles.group} aria-labelledby="status-components">
        <h2 id="status-components" className={styles.h}>Components</h2>
        <ul className={styles.rows}>
          {(data ? Object.entries(data.components) : Object.keys(labels).map((k) => [k, "…"] as const)).map(([k, v]) => (
            <li key={k} className={styles.row}>
              <span>{labels[k] ?? k}</span>
              <span className={`${styles.pill} ${styles[v === "…" ? "warn" : tone(v)]}`}>{v === "credits" ? "ok (credits)" : v}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.group} aria-labelledby="status-models">
        <h2 id="status-models" className={styles.h}>Live endpoints per model</h2>
        <ul className={styles.rows}>
          {(data?.models ?? []).map((m) => (
            <li key={m.model} className={styles.row}>
              <code className={styles.mono}>{m.model}</code>
              <span className={`${styles.pill} ${styles[m.endpoints > 0 ? "ok" : "warn"]}`}>
                {m.endpoints} {m.endpoints === 1 ? "endpoint" : "endpoints"}
              </span>
            </li>
          ))}
          {!data ? <li className={styles.row}>…</li> : null}
        </ul>
      </section>

      {!data || speed ? (
        <section className={styles.group} aria-labelledby="status-speed">
          <h2 id="status-speed" className={styles.h}>Time to first token</h2>
          <dl className={styles.stats}>
            <Figure label={lead ? `${lead.title}, ${lead.window}` : "Fastest route, median first token"} value={data ? (lead ? ms(lead.ms) : "–") : "…"} />
            <Figure label="Requests it is over" value={data ? (lead ? num(lead.n) : "–") : "…"} />
            <Figure label={net?.p50_ms != null ? `Whole network, median, ${windowLabel(net.window)}` : "Whole network, median"} value={data ? (net?.p50_ms != null ? ms(net.p50_ms) : "–") : "…"} />
            <Figure label="Requests it is over" value={data ? (net ? num(net.n) : "–") : "…"} />
            {whole ? (
              <>
                <Figure label={`End to end, median, ${windowLabel(whole.window)}`} value={ms(whole.p50_ms)} />
                <Figure label="Requests it is over" value={num(whole.n)} />
              </>
            ) : null}
          </dl>
          {lead ? <p className={styles.foot}>{lead.route ? `Fastest route now: ${lead.route}. ` : ""}Timed at the provider, from receiving a request to its first token.{whole ? " End to end adds the gateway’s own time and the trip to the provider." : ""} CUSP’s own checks are left out.</p> : null}
        </section>
      ) : null}

      <section className={styles.group} aria-labelledby="status-traffic">
        <h2 id="status-traffic" className={styles.h}>Last hour</h2>
        <dl className={styles.stats}>
          <Figure label="Requests" value={lh ? num(lh.n) : "…"} />
          <Figure label="Succeeded" value={lh ? (lh.n ? `${Math.round(((lh.ok ?? 0) / lh.n) * 100)}%` : "–") : "…"} />
          <Figure label={lh && lh.ttft_p50_ms == null && lh.ttft_ms != null ? "Avg. first token" : "Median first token"} value={lh ? ms(lh.ttft_p50_ms ?? lh.ttft_ms) : "…"} />
          <Figure label="Status check took" value={data ? ms(data.checked_in_ms) : "…"} />
        </dl>
      </section>

      <p className={styles.foot}>
        All figures since launch: <a href="/stats" className={styles.link}>Stats</a>.
      </p>
      <p className={styles.foot}>
        Source: <a href={`${apiBase}/v1/status`} className={styles.link}>{`${apiBase}/v1/status`}</a>, refreshed every 30
        seconds.
      </p>
    </div>
  );
}
