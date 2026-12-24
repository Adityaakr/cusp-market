"use client";

/**
 * The hero's status chip: the network right now, read from the public gateway, linking to the status page. The lead
 * word is green when the gateway reports operational; while it loads the chip keeps its size and says so.
 */
import Link from "next/link";
import { useGateway } from "./useGateway";
import styles from "./Hero.module.css";

export function HeroChip() {
  const live = useGateway();
  const online = live.endpoints.filter((e) => e.connected).length;
  const models = new Set(live.endpoints.filter((e) => e.connected).map((e) => e.model)).size;
  const ok = live.state === "ready" && live.status === "operational";
  const parts =
    live.state === "ready"
      ? [
          ok ? "Network live" : "Network degraded",
          `${models} ${models === 1 ? "model" : "models"} serving`,
          live.lastHour.ttftMs !== null ? `${live.lastHour.ttftMs} ms median first token` : `${online} endpoints online`,
        ]
      : live.state === "error"
        ? ["Network status", "open the status page"]
        : ["Network status", "reading the gateway…"];
  return (
    <Link href="/status" className={styles.chip} data-ok={ok || undefined} data-state={live.state}>
      {parts.map((p, i) => (
        <span key={i} className={i === 0 ? styles.chipLead : undefined}>
          {p}
        </span>
      ))}
      <svg className={styles.chipArrow} width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M3 8h9.5M8.5 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    </Link>
  );
}
