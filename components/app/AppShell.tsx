"use client";

/** Frame for every /app page: providers, nav, local-mode bar, content column, footer. */
import Link from "next/link";
import type { ReactNode } from "react";
import { EdgeLines } from "@/components/layout/EdgeLines";
import { LogoMark } from "@/components/layout/Logo";
import { AppNav } from "./AppNav";
import { AppProviders } from "./AppProviders";
import { useCusp, useLocalClient, useNow } from "./cusp";
import { useToast } from "./Toast";
import styles from "./AppShell.module.css";

function LocalBar() {
  const local = useLocalClient();
  const { client } = useCusp();
  const toast = useToast();
  const now = useNow(1000);
  if (!client) return null;
  if (!local) {
    return (
      <div className={styles.bar}>
        <span className={styles.barText}>
          <b>Chain mode.</b> Reading the CUSP programs at {client.network.replace("Chain · ", "")}.
        </span>
      </div>
    );
  }
  const offset = local.dev.offset();
  const days = offset / 86_400_000;
  return (
    <div className={styles.bar}>
      <span className={styles.barText}>
        <b>Local mode.</b> An in-memory demo market in this browser: providers, bids and prices are generated, nothing is onchain.
        {offset > 0 ? (
          <span className={styles.clock}>
            clock +{days >= 1 ? `${days.toFixed(1)}d` : `${Math.round(offset / 60000)}m`} · {new Date(now).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
          </span>
        ) : null}
      </span>
      <span className={styles.barActions}>
        <button
          type="button"
          className={styles.barButton}
          onClick={() => {
            local.dev.advance(60 * 60_000);
            toast.push({ tone: "info", title: "Market clock moved forward one hour" });
          }}
        >
          +1 hour
        </button>
        <button
          type="button"
          className={styles.barButton}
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
      </span>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <AppProviders>
      <AppNav />
      <div className={styles.page}>
        <EdgeLines />
        <LocalBar />
        <div className={styles.content}>{children}</div>
        <footer className={styles.footer}>
          <span className={styles.footBrand}>
            <LogoMark size={18} />
            <span className="t-body-14">CUSP · the forward market for inference on Solana</span>
          </span>
          <span className={styles.footLinks}>
            <Link href="/" className="t-body-14">
              Site
            </Link>
            <Link href="/#features" className="t-body-14">
              Mechanism
            </Link>
            <Link href="/#pricing" className="t-body-14">
              Fees
            </Link>
            <Link href="/contact-us" className="t-body-14">
              Join the pilot
            </Link>
          </span>
        </footer>
      </div>
    </AppProviders>
  );
}
