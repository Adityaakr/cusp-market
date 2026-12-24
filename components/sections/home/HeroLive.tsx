"use client";

/**
 * The live network as a timing sheet. A millisecond scale runs left to right from 0 to 1,000 ms; the red finish line
 * is the last hour's median time to first token across the network and each live endpoint's own median is marked
 * under the scale. Four live figures sit beside it. Space is reserved for every value, so nothing moves when data
 * arrives; loading and error states say what is happening in place.
 */
import { useGateway } from "./useGateway";
import styles from "./Hero.module.css";

const MAX = 1000;
const ticks = Array.from({ length: 41 }, (_, i) => i * 25);

export function HeroLive() {
  const live = useGateway();
  const ttft = live.lastHour.ttftMs;
  const online = live.endpoints.filter((e) => e.connected).length;
  const pos = (ms: number) => `${(Math.min(ms, MAX) / MAX) * 100}%`;
  const ready = live.state === "ready";
  const fig = (v: number | null | undefined) => (ready && v !== null && v !== undefined ? v.toLocaleString("en-US") : "–");

  return (
    <div className={styles.live} data-state={live.state}>
      <figure className={styles.ruler}>
        <figcaption className={styles.rulerHead}>
          <span>Time to first token, live network, last hour</span>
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
            <span className={styles.finish} style={{ left: pos(ttft) }}>
              <b>
                {ttft}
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
          <dt>Requests, last hour</dt>
          <dd>{fig(live.lastHour.n)}</dd>
        </div>
        <div>
          <dt>Median first token</dt>
          <dd>
            {fig(ttft)}
            <small>ms</small>
          </dd>
        </div>
        <div>
          <dt>Endpoints online</dt>
          <dd>{fig(online)}</dd>
        </div>
        <div>
          <dt>Open models listed</dt>
          <dd>{fig(live.models.length)}</dd>
        </div>
      </dl>
    </div>
  );
}
