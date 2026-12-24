"use client";

/** A small dot at the foot of the sidebar: live network (and which gateway) or sample data. Links to Settings. */
import Link from "next/link";
import { useApi } from "./api";
import { cx } from "./ui";
import styles from "./DataSource.module.css";

export function DataSource({ variant }: { variant: "sidebar" | "strip" }) {
  const { api, ready } = useApi();
  if (variant === "strip") return null;
  if (!ready) return <div className={styles.line} aria-hidden="true" />;
  const live = api.source === "live";
  const host = api.baseUrl ? new URL(api.baseUrl).host : null;
  return (
    <Link href="/app/settings" className={styles.line} title={live ? `Reading ${host}. Change in Settings.` : "Showing sample data. Connect a gateway in Settings."}>
      <span className={cx(styles.dot, !live && styles.dotSample)} aria-hidden="true" />
      <span>{live ? "Live network" : "Sample data"}</span>
    </Link>
  );
}
