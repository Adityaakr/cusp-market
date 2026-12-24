/**
 * Footer: on ink, continuing the closing band. The brand line, the link columns from lib/site.ts and a bottom bar.
 * Rules divide; nothing floats.
 */
import Link from "next/link";
import { brand, footerColumns, repoUrl } from "@/lib/site";
import { LogoMark, Wordmark } from "./Logo";
import styles from "./Footer.module.css";

export function Footer() {
  return (
    <footer className={`cusp-dark ${styles.footer}`}>
      <div className={styles.inner}>
        <div className={styles.top}>
          <div className={styles.brand}>
            <Link href="/" className={styles.logo} aria-label="CUSP home">
              <LogoMark size={36} tone="white" />
              <Wordmark size={22} tone="white" />
            </Link>
            <p className={styles.line}>{brand.footerLine}</p>
          </div>
          {footerColumns.map((col) => (
            <nav key={col.label} className={styles.col} aria-label={col.label}>
              <p className={styles.label}>{col.label}</p>
              <ul>
                {col.links.map((l) => (
                  <li key={l.label}>
                    {/^https?:/.test(l.href) ? (
                      <a href={l.href} target="_blank" rel="noreferrer">
                        {l.label}
                      </a>
                    ) : (
                      <Link href={l.href}>{l.label}</Link>
                    )}
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
        <div className={styles.bottom}>
          <p>© 2026 CUSP</p>
          <a href={repoUrl} target="_blank" rel="noreferrer" className={styles.mono}>
            GitHub
          </a>
        </div>
      </div>
    </footer>
  );
}
