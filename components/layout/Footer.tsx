/**
 * Footer (Framer component mTSIMX7pF), with CUSP content from the CUSP Framer project,
 * preceded by the page layout's 120px "Footer Divider".
 * Desktop: brand panel (70%) + contact panel; newsletter panel (50%) + three
 * right-aligned link columns; bottom bar. The panels abut on 1px Border-token lines.
 * The template's 1020px sky gradient is pinned to the footer's bottom edge, so it runs up
 * through the divider into the Final CTA above. Phone: stacked, centred, no divider.
 */
import Link from "next/link";
import { FrameLines } from "@/components/sections/market/FrameLines";
import { Eyebrow } from "@/components/ui/Eyebrow";
import { brand, footerColumns } from "@/lib/site";
import { LogoMark, Wordmark } from "./Logo";
import { NewsletterForm } from "./NewsletterForm";
import styles from "./Footer.module.css";

/** Faint request log (the template footer's terminal block, Main Grey at 20%): one request through CUSP. */
const terminal = `request:
> qwen/qwen3-8b, 1,184 tokens

routing…
→ 3 endpoints, price × score
→ seed assigned, hold placed
→ streamed from a provider node

receipt:
+ provider signature ok
+ hashes match relayed bytes
+ countersigned by the gateway

status: paid, voucher sent ✓`;

export function Footer() {
  return (
    <div className={styles.wrap}>
      <span className={styles.gradient} aria-hidden="true" />
      <div className={styles.divider} aria-hidden="true">
        <FrameLines />
      </div>
      <footer className={styles.footer}>
        <FrameLines stars={false} />
        <div className={styles.content}>
          <div className={styles.rowTop}>
            <div className={`${styles.panel} ${styles.brand}`}>
              <Link href="/" className={styles.brandLogo} aria-label="CUSP home">
                <LogoMark size={48} />
                <Wordmark size={28.5} />
              </Link>
              <p className={`t-body-16 ${styles.brandText}`}>{brand.description}</p>
              <span className={styles.terminalFrame} aria-hidden="true">
                <pre className={styles.terminal}>{terminal}</pre>
              </span>
            </div>
            <div className={`${styles.panel} ${styles.contact}`}>
              <Eyebrow className={styles.label}>contact</Eyebrow>
              <Link href="/contact-us" className={styles.contactLink}>
                Contact page
              </Link>
            </div>
          </div>

          <div className={styles.rowMid}>
            <div className={`${styles.panel} ${styles.newsletter}`}>
              <Eyebrow className={styles.label}>newsletter</Eyebrow>
              <p className="t-title-24">Stay connected</p>
              <NewsletterForm />
            </div>
            {footerColumns.map((col) => (
              <nav key={col.label} className={`${styles.panel} ${styles.column}`} aria-label={col.label}>
                <Eyebrow className={styles.label}>{col.label}</Eyebrow>
                <ul className={styles.columnLinks}>
                  {col.links.map((link) => (
                    <li key={link.label}>
                      <Link className={`t-link ${styles.footerLink}`} href={link.href}>
                        {link.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>
            ))}
          </div>

          <div className={`${styles.panel} ${styles.bottom}`}>
            <p className="t-body-14">© 2026 CUSP | Apache-2.0 | Devnet, test tokens only</p>
            <p className={`t-body-14 ${styles.credit}`}>
              Design based on the Verseo template by <span className={styles.creditName}>Tvorba</span>
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}
