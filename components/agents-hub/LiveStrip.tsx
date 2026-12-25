"use client";

/** What is live now, from the public gateway: models with a provider, and providers taking requests. */
import Link from "next/link";
import { useGateway } from "@/components/sections/home/useGateway";
import styles from "./AgentsHub.module.css";

export function LiveStrip() {
  const live = useGateway();
  const n = (v: number | null | undefined) => (live.state === "loading" ? "…" : v == null ? "not available" : String(v));
  const cells = [
    { label: "Models live", value: n(live.state === "ready" ? live.models.filter((m) => m.endpoints > 0).length : null) },
    { label: "Providers routable", value: n(live.network?.providersOnline) },
    { label: "Gateway", value: live.state === "loading" ? "…" : live.state === "error" ? "not reachable" : live.status, ok: live.status === "operational" },
  ];
  return (
    <section className={styles.live} aria-label="Live now">
      <dl aria-live="polite">
        {cells.map((c) => (
          <div key={c.label}>
            <dt>{c.label}</dt>
            <dd data-ok={c.ok || undefined}>{c.value}</dd>
          </div>
        ))}
      </dl>
      <Link href="/status">Status page</Link>
    </section>
  );
}
