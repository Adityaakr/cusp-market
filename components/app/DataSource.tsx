"use client";

/**
 * Where the app's data comes from: the live gateway (and its host), or sample data. "sidebar": a compact card at the
 * foot of the desktop sidebar. "strip": a one-line bar above the content below desktop.
 */
import Link from "next/link";
import { useApi } from "./api";
import { cx } from "./ui";
import styles from "./DataSource.module.css";

export function DataSource({ variant }: { variant: "sidebar" | "strip" }) {
  const { api, ready } = useApi();
  if (!ready) return <div className={cx(styles.root, styles[variant], styles.placeholder)} aria-hidden="true" />;
  const live = api.source === "live";
  const host = api.baseUrl ? new URL(api.baseUrl).host : null;
  return (
    <div className={cx(styles.root, styles[variant])}>
      <p className={styles.head}>
        <span className={cx(styles.dot, live && styles.dotChain)} aria-hidden="true" />
        <b>{live ? "Live gateway" : "Sample data"}</b>
      </p>
      <p className={styles.text}>
        {live ? (
          <>
            Reading <span className="t-mono">{host}</span>. Pages the gateway does not serve yet say so and show sample data.
          </>
        ) : (
          <>Every figure here is sample data shaped like the gateway&apos;s answers. Connect a gateway to see the live network.</>
        )}
      </p>
      <div className={styles.actions}>
        <Link className={styles.button} href="/app/settings">
          {live ? "Change" : "Connect a gateway"}
        </Link>
      </div>
    </div>
  );
}
