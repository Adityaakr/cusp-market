/**
 * Final CTA (Framer component Nl0qDHEcm, in the template's page layout).
 * Copy: the developer and provider starting points from docs/spec.md.
 * Appears: eyebrow 0s, heading and text 0.1s, buttons 0.2s.
 * Rendered on the home page and at the end of every inner page.
 */
import { Appear } from "@/components/ui/Appear";
import { Button } from "@/components/ui/Button";
import { Eyebrow } from "@/components/ui/Eyebrow";
import { sectionIds } from "@/lib/site";
import { FinalCtaGrid } from "./final-cta/FinalCtaGrid";
import styles from "./final-cta/FinalCta.module.css";
import { FrameLines } from "./market/FrameLines";

export const finalCtaCopy = {
  eyebrow: "start building",
  titleLines: ["Call any open model.", "Check every answer."],
  description:
    "Sign in with a Solana wallet to get starter credits. Create a key, point the SDK you already use at CUSP and send a request. Or run a node and start serving.",
  primary: { label: "Start building", href: "/docs/quickstart" },
  secondary: { label: "Run a node", href: "/#node-setup" },
} as const;

export function FinalCta() {
  return (
    <section id={sectionIds.finalCta} aria-labelledby="final-cta-title" className={styles.section}>
      <FinalCtaGrid />
      <span className={styles.phoneFrame}>
        <FrameLines />
      </span>
      <div className={styles.text}>
        <div className={styles.title}>
          <div className={styles.top}>
            <Appear delay={0}>
              <Eyebrow>{finalCtaCopy.eyebrow}</Eyebrow>
            </Appear>
            <Appear delay={0.1}>
              <h2 id="final-cta-title" className={`t-h1 ${styles.heading}`}>
                {finalCtaCopy.titleLines[0]} <br />
                {finalCtaCopy.titleLines[1]}
              </h2>
            </Appear>
          </div>
          <Appear delay={0.1}>
            <p className={`t-body-18 ${styles.description}`}>{finalCtaCopy.description}</p>
          </Appear>
        </div>
        <Appear delay={0.2} className={styles.buttons}>
          <Button href={finalCtaCopy.primary.href} width={142} className={styles.button}>
            {finalCtaCopy.primary.label}
          </Button>
          <Button href={finalCtaCopy.secondary.href} variant="secondary" width={142} className={styles.button} aria-haspopup="dialog">
            {finalCtaCopy.secondary.label}
          </Button>
        </Appear>
      </div>
    </section>
  );
}
