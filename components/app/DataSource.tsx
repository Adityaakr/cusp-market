"use client";

/** A word at the foot of the sidebar: live network (and which gateway) or sample data. Links to Settings. */
import Link from "next/link";
import { useApi } from "./api";
import styles from "./DataSource.module.css";

export function DataSource({ variant }: { variant: "sidebar" | "strip" }) {
  const { api, ready } = useApi();
  if (variant === "strip") return null;
  if (!ready) return <div className={styles.line} aria-hidden="true" />;
  const live = api.source === "live";
  const host = api.baseUrl ? new URL(api.baseUrl).host : null;
  return (
    <Link href="/app/settings" className={styles.line} title={live ? `Reading ${host}. Change in Settings.` : "Showing sample data. Connect a gateway in Settings."}>
      {live ? (
        <span>
          <b className={styles.live}>Live</b> network
        </span>
      ) : (
        <b className={styles.sample}>Sample data</b>
      )}
    </Link>
  );
}
