"use client";

/** Frame for every /app page: providers, sidebar and top bar, the data-source strip, content column, footer. */
import Link from "next/link";
import type { ReactNode } from "react";
import { LogoMark } from "@/components/layout/Logo";
import { AppNav } from "./AppNav";
import { AppProviders } from "./AppProviders";
import { DataSource } from "./DataSource";
import styles from "./AppShell.module.css";

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <AppProviders>
      <a href="#app-main" className={styles.skip}>
        Skip to content
      </a>
      <AppNav />
      <div className={styles.page}>
        <div className={styles.column}>
          <DataSource variant="strip" />
          <main id="app-main" className={styles.content}>
            {children}
          </main>
          <footer className={styles.footer}>
            <span className={styles.footBrand}>
              <LogoMark size={16} />
              <span>CUSP · the forward market for inference on Solana</span>
            </span>
            <span className={styles.footLinks}>
              <Link href="/">Site</Link>
              <Link href="/#features">Mechanism</Link>
              <Link href="/#pricing">Fees</Link>
              <Link href="/contact-us">Join the pilot</Link>
            </span>
          </footer>
        </div>
      </div>
    </AppProviders>
  );
}
