/**
 * Closing band, at the end of the home page and every inner page: an ink band (the .cusp-dark scope) with the two
 * starting points from docs/spec.md and a finish line drawn across it. The only dark surface on the light site.
 */
import { Button } from "@/components/ui/Button";
import { sectionIds } from "@/lib/site";
import styles from "./ClosingBand.module.css";

export const finalCtaCopy = {
  titleLines: ["Call any open model.", "Check every answer."],
  description:
    "Sign in with a Solana wallet to get starter credits, create a key and point the SDK you already use at CUSP. Or run a node and start serving.",
  primary: { label: "Start building", href: "/docs/quickstart" },
  secondary: { label: "Run a node", href: "/#node-setup" },
} as const;

const ticks = Array.from({ length: 49 }, (_, i) => i);

export function ClosingBand() {
  return (
    <section id={sectionIds.finalCta} aria-labelledby="final-cta-title" className={`cusp-dark ${styles.section}`}>
      <div className={styles.inner}>
        <h2 id="final-cta-title" className={styles.title}>
          {finalCtaCopy.titleLines[0]}
          <br />
          {finalCtaCopy.titleLines[1]}
        </h2>
        <div className={styles.side}>
          <p className={styles.text}>{finalCtaCopy.description}</p>
          <div className={styles.actions}>
            <Button href={finalCtaCopy.primary.href} variant="primary" arrow>
              {finalCtaCopy.primary.label}
            </Button>
            <Button href={finalCtaCopy.secondary.href} variant="secondary">
              {finalCtaCopy.secondary.label}
            </Button>
          </div>
        </div>
      </div>
      <div className={styles.scale} aria-hidden="true">
        {ticks.map((t) => (
          <span key={t} data-major={t % 8 === 0 || undefined} />
        ))}
        <i className={styles.finish} />
      </div>
    </section>
  );
}
