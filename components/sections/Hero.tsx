/**
 * Hero. The approved headline ("The open market / for verifiable AI inference on [Solana mark] Solana") and subline,
 * set with restraint: a normal-width headline, generous space, small supporting type. The subline links to
 * /verification, which says what each of its claims proves. Under it, the live network on a
 * millisecond scale (the photo-finish detail): the red line is the last hour's median time to first token, with each
 * live endpoint's own median marked under the scale, and four live figures. Every figure comes from the public gateway.
 */
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { brand, sectionIds } from "@/lib/site";
import { HeroChip } from "./home/HeroChip";
import { HeroLive } from "./home/HeroLive";
import styles from "./home/Hero.module.css";

export const heroCopy = {
  /** Two lines, as the owner set them. The second has the official Solana logomark inline before the word "Solana". */
  titleLines: ["The open market", "for verifiable AI inference on", "Solana"],
  subline: brand.subline,
  proof: { label: "How verification works", href: "/verification" },
  primary: { label: "Start building", href: "/docs/quickstart" },
  secondary: { label: "Run a node", href: "/#node-setup" },
} as const;

export function Hero() {
  return (
    <section id={sectionIds.hero} aria-labelledby="hero-title" className={styles.hero}>
      <div className={styles.container}>
        <HeroChip />
        <h1 id="hero-title" className={styles.title}>
          <span className={styles.line}>{heroCopy.titleLines[0]}</span>{" "}
          <span className={styles.line}>
            {heroCopy.titleLines[1]}{" "}
            <span className={styles.solana}>
              {/* Official Solana logomark (solana.com/branding, solanaLogoMark.svg), unmodified, as a reference. */}
              <img src="/logos/solana-logomark.svg" alt="" width={101} height={88} className={styles.solanaMark} draggable={false} />
              {heroCopy.titleLines[2]}
            </span>
          </span>
        </h1>
        <div className={styles.under}>
          <p className={styles.description}>
            {heroCopy.subline}{" "}
            <Link href={heroCopy.proof.href} className={styles.proof}>
              {heroCopy.proof.label}
            </Link>
          </p>
          <div className={styles.actions}>
            <Button href={heroCopy.primary.href} variant="primary" arrow>
              {heroCopy.primary.label}
            </Button>
            <Button href={heroCopy.secondary.href} variant="secondary">
              {heroCopy.secondary.label}
            </Button>
          </div>
        </div>
        <HeroLive />
      </div>
    </section>
  );
}
