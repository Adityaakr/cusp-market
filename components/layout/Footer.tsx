/**
 * Footer (Framer component mTSIMX7pF), with CUSP content from the CUSP Framer project.
 * Desktop: brand panel (70%) + contact panel; newsletter panel (50%) + three
 * right-aligned link columns; bottom bar. Sky gradient behind. Phone: stacked, centred.
 */
import Link from "next/link";
import { Eyebrow } from "@/components/ui/Eyebrow";
import { brand, footerColumns } from "@/lib/site";
import { LogoMark, Wordmark } from "./Logo";
import { NewsletterForm } from "./NewsletterForm";
import styles from "./Footer.module.css";

/** Faded claim-lifecycle snippet (from the CUSP Framer footer, wording per the product doc). */
const terminal = `claim_lifecycle:
> 1,000M tokens, one delivery month

settling…
→ provider bonded
→ sealed auction cleared
→ claims redeemed per receipt

output:
+ escrow released on delivery
+ unused claims resold
+ misses refunded, bond pays penalty

status: window settled ✓`;

export function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={styles.content}>
        <div className={styles.rowTop}>
          <div className={`${styles.panel} ${styles.brand}`}>
            <Link href="/" className={styles.brandLogo} aria-label="CUSP home">
              <LogoMark size={48} />
              <Wordmark size={28.5} />
            </Link>
            <p className={`t-body-16 ${styles.brandText}`}>{brand.description}</p>
            <pre className={styles.terminal} aria-hidden="true">
              {terminal}
            </pre>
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
                    <Link className={`t-body-16 ${styles.footerLink}`} href={link.href}>
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        <div className={`${styles.panel} ${styles.bottom}`}>
          <p className="t-body-14">© 2026 CUSP | All Rights Reserved</p>
          <p className={`t-body-14 ${styles.credit}`}>Design based on the Verseo template by Tvorba</p>
        </div>
      </div>
    </footer>
  );
}
