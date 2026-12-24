"use client";

/**
 * The live network as a timing sheet. A millisecond scale runs left to right from 0 to 1,000 ms; the red finish line
 * is the network's median time to first token (answered requests, last 24 hours, or all time when that is empty), the
 * same value as the red tile, and each live endpoint's own median is marked under the scale. Beside it: requests and
 * tokens served all time, and providers registered on chain with how many are online now, all from GET
 * /v1/network/stats. Space is reserved for every value, so nothing moves when data arrives.
 */
import { compact, useGateway } from "./useGateway";
import styles from "./Hero.module.css";

const MAX = 1000;
const ticks = Array.from({ length: 41 }, (_, i) => i * 25);

export function HeroLive() {
  const live = useGateway();
  const ft = live.firstToken;
  const ttft = ft?.ms ?? null;
  const net = live.network;
  const pos = (ms: number) => `${(Math.min(ms, MAX) / MAX) * 100}%`;
  const ready = live.state === "ready";
  const fig = (v: number | null | undefined) => (ready && v !== null && v !== undefined ? v.toLocaleString("en-US") : "–");
  const big = (v: number | null | undefined) => (ready && v !== null && v !== undefined ? compact(v) : "–");

  return (
    <div className={styles.live} data-state={live.state}>
      <figure className={styles.ruler}>
        <figcaption className={styles.rulerHead}>
          <span>Median time to first token, live network{ready && ft ? `, ${ft.label}` : ""}</span>
          <span className={styles.rulerState}>
            {live.state === "loading" ? "Reading the gateway…" : live.state === "error" ? "Gateway unreachable" : "Live"}
          </span>
        </figcaption>
        <div className={styles.scale} aria-hidden="true">
          {ticks.map((t) => (
            <span
              key={t}
              className={styles.tick}
              data-major={t % 250 === 0 || undefined}
              data-mid={t % 50 === 0 && t % 250 !== 0 ? "" : undefined}
              data-edge={t === MAX ? "end" : undefined}
              style={{ left: pos(t) }}
            >
              {t % 250 === 0 ? <b>{t === 0 ? "0" : t === MAX ? "1,000 ms" : t}</b> : null}
            </span>
          ))}
          {live.endpoints
            .filter((e) => e.ttftMs !== null)
            .map((e) => (
              <span key={e.model + e.node} className={styles.mark} style={{ left: pos(e.ttftMs as number) }} />
            ))}
          {ttft !== null ? (
            <span className={styles.finish} style={{ left: pos(ttft) }} data-end={ttft > MAX * 0.85 || undefined}>
              <b>
                {ttft.toLocaleString("en-US")}
                <small> ms</small>
              </b>
            </span>
          ) : null}
        </div>
        <p className={styles.legend}>
          <span className={styles.legendFinish} aria-hidden="true" /> network median
          <span className={styles.legendMark} aria-hidden="true" /> one endpoint’s median
        </p>
      </figure>

      <dl className={styles.stats}>
        <div>
          <dt>Requests served, all time</dt>
          {ready && !net ? <dd className={styles.quiet}>Not available</dd> : <dd>{big(net?.requestsServed)}</dd>}
        </div>
        <div>
          <dt>Median first token, {ft?.short ?? "24h"}</dt>
          {ready && ttft === null ? (
            <dd className={styles.quiet}>Not measured yet</dd>
          ) : (
            <dd>
              {fig(ttft)}
              <small>ms</small>
            </dd>
          )}
        </div>
        <div>
          <dt>Tokens served, all time</dt>
          {ready && !net ? <dd className={styles.quiet}>Not available</dd> : <dd>{big(net?.tokensServed)}</dd>}
        </div>
        <div>
          <dt>Providers registered on chain</dt>
          {ready && (!net || net.onChain === null) ? (
            <dd className={styles.quiet}>Not available</dd>
          ) : (
            <dd>
              {fig(net?.onChain)}
              {ready && net ? <small>{net.providersOnline.toLocaleString("en-US")} online now</small> : null}
            </dd>
          )}
        </div>
      </dl>
    </div>
  );
}
