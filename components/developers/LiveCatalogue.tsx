"use client";

/**
 * The live model catalogue: every listed model with its cheapest price, first token, speed and context, read from the
 * gateway in the browser. First token and speed are the serving node's median over its recent requests. A model nobody
 * serves says so instead of showing a number. Loading, error (with retry) and empty states included.
 */
import Link from "next/link";
import { retryGateway, useGateway, type Live, type LiveEndpoint, type LiveModel } from "@/components/sections/home/useGateway";
import { contextLen, perM } from "@/lib/cusp/format";
import { useState } from "react";
import { ModelLabel } from "@/components/ui/MakerLogo";
import styles from "./Developers.module.css";

export type CatalogueRow = LiveModel & { best: LiveEndpoint | null };

export function catalogueRows(live: Live): CatalogueRow[] {
  return live.models
    .map((m) => {
      const eps = live.endpoints.filter((e) => e.model === m.id && e.connected && e.priceOut !== null);
      return { ...m, best: eps.sort((a, b) => a.priceOut! - b.priceOut!)[0] ?? null };
    })
    .sort((a, b) => Number(!a.best) - Number(!b.best) || (a.best?.priceOut ?? 0) - (b.best?.priceOut ?? 0));
}

export function StateWord({ live }: { live: Live }) {
  return <span className={live.state === "ready" ? styles.liveWord : styles.mutedWord}>{live.state === "ready" ? "Live" : live.state === "loading" ? "Reading" : "Unavailable"}</span>;
}

export function GatewayError() {
  return (
    <div className={styles.state} role="alert">
      <p>The gateway did not answer, so there are no prices to show.</p>
      <button type="button" className={styles.smallButton} onClick={retryGateway}>
        Try again
      </button>
    </div>
  );
}

function CopyId({ id }: { id: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={styles.copyId}
      data-copied={done || undefined}
      aria-label={`Copy model id ${id}`}
      onClick={() =>
        navigator.clipboard.writeText(id).then(
          () => {
            setDone(true);
            window.setTimeout(() => setDone(false), 1400);
          },
          () => undefined,
        )
      }
    >
      <span>{id}</span>
      <span className={styles.copyWord} aria-live="polite">
        {done ? "Copied" : "Copy"}
      </span>
    </button>
  );
}

export function LiveCatalogue() {
  const live = useGateway();
  const rows = catalogueRows(live);
  const none = <span className={styles.none}>–</span>;
  return (
    <section className={styles.panel} aria-label="Live model catalogue">
      <header className={styles.panelHead}>
        <span>Models, USDC per 1M tokens</span>
        <StateWord live={live} />
      </header>
      {live.state === "error" ? (
        <GatewayError />
      ) : (
        <div className={styles.scroll} tabIndex={0} role="region" aria-label="Models table">
          <table className={styles.table} aria-busy={live.state === "loading"}>
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col" className={styles.num}>
                  Input
                </th>
                <th scope="col" className={styles.num}>
                  Output
                </th>
                <th scope="col" className={styles.num}>
                  First token
                </th>
                <th scope="col" className={styles.num}>
                  Speed
                </th>
                <th scope="col" className={styles.num}>
                  Context
                </th>
              </tr>
            </thead>
            <tbody>
              {live.state === "loading"
                ? [0, 1, 2, 3].map((i) => (
                    <tr key={i} aria-hidden="true">
                      {[0, 1, 2, 3, 4, 5].map((j) => (
                        <td key={j}>
                          <span className={styles.skeleton} />
                        </td>
                      ))}
                    </tr>
                  ))
                : rows.map((m) => (
                    <tr key={m.id} data-off={!m.best || undefined}>
                      <th scope="row">
                        <ModelLabel id={m.id}>
                          <span className={styles.modelName}>{m.name}</span>
                        </ModelLabel>
                        <CopyId id={m.id} />
                      </th>
                      {m.best ? (
                        <>
                          <td className={styles.num}>{perM(m.best.priceIn)}</td>
                          <td className={styles.num}>{perM(m.best.priceOut)}</td>
                          <td className={styles.num}>{m.best.ttftMs === null ? none : `${m.best.ttftMs} ms`}</td>
                          <td className={styles.num}>{m.best.tps === null ? none : `${Math.round(m.best.tps)} tok/s`}</td>
                        </>
                      ) : (
                        <td colSpan={4} className={styles.offNote}>
                          Nobody serves it now. A request goes to the closest live model.
                        </td>
                      )}
                      <td className={styles.num}>{m.context ? contextLen(m.context) : none}</td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
      )}
      <footer className={styles.panelFoot}>
        <span>Cheapest live offer, every fee included. First token and speed: the serving node&apos;s median over recent requests.</span>
        <Link href="/app/models">All providers</Link>
      </footer>
    </section>
  );
}
