"use client";

/**
 * Where the app's data comes from, and the local demo's clock controls.
 * "sidebar": a compact card at the foot of the desktop sidebar.
 * "strip": a one-line bar above the content below desktop.
 */
import { useCusp, useLocalClient, useNow } from "./cusp";
import { useToast } from "./Toast";
import { cx } from "./ui";
import styles from "./DataSource.module.css";

export function DataSource({ variant }: { variant: "sidebar" | "strip" }) {
  const local = useLocalClient();
  const { client } = useCusp();
  const toast = useToast();
  const now = useNow(1000);
  if (!client) return <div className={cx(styles.root, styles[variant], styles.placeholder)} aria-hidden="true" />;

  if (!local) {
    return (
      <div className={cx(styles.root, styles[variant])}>
        <p className={styles.head}>
          <span className={cx(styles.dot, styles.dotChain)} aria-hidden="true" />
          <b>Chain mode</b>
        </p>
        <p className={styles.text}>Reading the CUSP programs at {client.network.replace("Chain · ", "")}.</p>
      </div>
    );
  }

  const offset = local.dev.offset();
  const days = offset / 86_400_000;
  const clock = offset > 0 ? `+${days >= 1 ? `${days.toFixed(1)}d` : `${Math.round(offset / 60000)}m`} · ${new Date(now).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : null;

  return (
    <div className={cx(styles.root, styles[variant])}>
      <p className={styles.head}>
        <span className={styles.dot} aria-hidden="true" />
        <b>Local mode</b>
        {clock ? <span className={styles.clock}>clock {clock}</span> : null}
      </p>
      <p className={styles.text}>An in-memory demo market in this browser: providers, bids and prices are generated, nothing is onchain.</p>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.button}
          onClick={() => {
            local.dev.advance(60 * 60_000);
            toast.push({ tone: "info", title: "Market clock moved forward one hour" });
          }}
        >
          +1 hour
        </button>
        <button
          type="button"
          className={styles.button}
          onClick={() => {
            if (window.confirm("Reset the local market? Your local balances, bids and claims will be cleared.")) {
              local.dev.reset();
              Object.keys(window.localStorage)
                .filter((k) => k.startsWith("cusp.secret."))
                .forEach((k) => window.localStorage.removeItem(k));
              toast.push({ tone: "info", title: "Local market reset" });
            }
          }}
        >
          Reset demo
        </button>
      </div>
    </div>
  );
}
