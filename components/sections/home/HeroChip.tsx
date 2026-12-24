"use client";

/**
 * The hero's status chip: the network right now, read from the public gateway, linking to the status page. The lead
 * word is green when the gateway reports operational; while it loads the chip keeps its size and says so. Each item has
 * a long and a short label; phones show the short ones so the chip stays on one line down to 360px.
 */
import Link from "next/link";
import { useGateway } from "./useGateway";
import styles from "./Hero.module.css";

export function HeroChip() {
  const live = useGateway();
  const online = live.endpoints.filter((e) => e.connected).length;
  const models = new Set(live.endpoints.filter((e) => e.connected).map((e) => e.model)).size;
  const ok = live.state === "ready" && live.status === "operational";
  const parts: [string, string][] =
    live.state === "ready"
      ? [
          ok ? ["Network live", "Live"] : ["Network degraded", "Degraded"],
          [`${models} ${models === 1 ? "model" : "models"} serving`, `${models} ${models === 1 ? "model" : "models"}`],
          live.lastHour.ttftMs !== null
            ? [`${live.lastHour.ttftMs} ms median first token`, `${live.lastHour.ttftMs} ms first token`]
            : [`${online} endpoints online`, `${online} online`],
        ]
      : live.state === "error"
        ? [
            ["Network status", "Network status"],
            ["open the status page", "status page"],
          ]
        : [
            ["Network status", "Network status"],
            ["reading the gateway…", "reading…"],
          ];
  return (
    <Link href="/status" className={styles.chip} data-ok={ok || undefined} data-state={live.state}>
      {parts.map(([long, short], i) => (
        <span key={i} className={i === 0 ? styles.chipLead : undefined}>
          <span className={styles.chipLong}>{long}</span>
          <span className={styles.chipShort}>{short}</span>
        </span>
      ))}
      <svg className={styles.chipArrow} width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M3 8h9.5M8.5 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    </Link>
  );
}
