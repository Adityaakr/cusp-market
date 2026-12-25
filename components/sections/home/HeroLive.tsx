"use client";

/**
 * The live network as a timing sheet. A millisecond scale runs left to right from 0 to 1,000 ms; the finish line is
 * the median time to first token on the fastest route serving now, the same value as its tile: green, and red only
 * above a second. The route, its window and its request count are named, the whole network's median is in the tooltip
 * and on /status, and each live endpoint's own median is marked under the scale. Beside it: requests and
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
  const slow = ft?.slow || undefined;
  // The finish line would run through a scale number this close to it, so that number steps aside.
  const covered = (t: number) => ttft !== null && t > 0 && t < MAX && Math.abs(t - ttft) < 25;
  const pos = (ms: number) => `${(Math.min(ms, MAX) / MAX) * 100}%`;
  const ready = live.state === "ready";
  const fig = (v: number | null | undefined) => (ready && v !== null && v !== undefined ? v.toLocaleString("en-US") : "–");
  const big = (v: number | null | undefined) => (ready && v !== null && v !== undefined ? compact(v) : "–");

  return (
    <div className={styles.live} data-state={live.state}>
      <figure className={styles.ruler} title={ready ? ft?.detail : undefined}>
        <figcaption className={styles.rulerHead}>
          <span>{ft?.title ?? "Fastest route, median first token"}{ready && ft ? `, ${ft.window}` : ""}</span>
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
              {t % 250 === 0 && !covered(t) ? <b>{t === 0 ? "0" : t === MAX ? "1,000 ms" : t}</b> : null}
            </span>
          ))}
          {live.endpoints
            .filter((e) => e.ttftMs !== null)
            .map((e) => (
              <span key={e.model + e.node} className={styles.mark} style={{ left: pos(e.ttftMs as number) }} />
            ))}
          {ttft !== null ? (
            <span className={styles.finish} style={{ left: pos(ttft) }} data-end={ttft > MAX * 0.85 || undefined} data-slow={slow}>
              <b>
                {ttft.toLocaleString("en-US")}
                <small> ms</small>
              </b>
            </span>
          ) : null}
        </div>
        <p className={styles.legend}>
          <span className={styles.legendFinish} data-slow={slow} aria-hidden="true" /> {ft ? (ft.route ?? "whole network") : "fastest route"}, timed at the provider
          <span className={styles.legendMark} aria-hidden="true" /> one endpoint, recent requests
        </p>
      </figure>

      <dl className={styles.stats}>
        <div>
          <dt>Requests served, all time</dt>
          {ready && !net ? <dd className={styles.quiet}>Not available</dd> : <dd>{big(net?.requestsServed)}</dd>}
        </div>
        <div title={ready ? ft?.detail : undefined}>
          <dt>{ft?.title ?? "Fastest route, median first token"}{ft ? `, ${ft.windowShort}` : ""}</dt>
          {ready && ttft === null ? (
            <dd className={styles.quiet}>Not measured yet</dd>
          ) : (
            <dd className={styles.speed} data-slow={slow}>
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
          <dt>Providers on chain</dt>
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
