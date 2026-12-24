"use client";

/** Frame for every /app page: providers, sidebar and top bar, the data-source strip, content column, footer. */
import Link from "next/link";
import type { ReactNode } from "react";
import { LogoMark } from "@/components/layout/Logo";
import { AppNav } from "./AppNav";
import { AppProviders } from "./AppProviders";
import { DataSource } from "./DataSource";
import { ThemeController } from "./theme";
import styles from "./AppShell.module.css";

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <AppProviders>
      <ThemeController />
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
              <LogoMark size={16} tone="current" />
              <span>CUSP · the open marketplace for AI inference</span>
            </span>
            <span className={styles.footLinks}>
              <Link href="/">Site</Link>
              <Link href="/app/models#tiers">What receipts prove</Link>
              <Link href="/llms.txt">llms.txt</Link>
              <Link href="/contact-us">Contact</Link>
            </span>
          </footer>
        </div>
      </div>
    </AppProviders>
  );
}
