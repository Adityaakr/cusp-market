/**
 * Final CTA (Framer component Nl0qDHEcm, in the template's page layout).
 * Copy follows the CUSP Framer project, rewritten around reserved capacity backed by a
 * bond (consumption only, no resale or price-gain claims): the lifecycle steps match the
 * product doc. Appears: eyebrow 0s, heading and text 0.1s, buttons 0.2s.
 * Rendered on the home page and at the end of every inner page.
 */
import { Appear } from "@/components/ui/Appear";
import { Button } from "@/components/ui/Button";
import { Eyebrow } from "@/components/ui/Eyebrow";
import { primaryCta, sectionIds } from "@/lib/site";
import { FinalCtaGrid } from "./final-cta/FinalCtaGrid";
import styles from "./final-cta/FinalCta.module.css";
import { FrameLines } from "./market/FrameLines";

export const finalCtaCopy = {
  eyebrow: "built on solana",
  titleLines: ["Lock in inference", "before you need it"],
  description:
    "Providers bond and presell a block, buyers reserve it at one clearing price and redeem through the gateway, and a missed delivery is refunded with a penalty from the bond.",
  primary: primaryCta,
  secondary: { label: "How claims work", href: `/#${sectionIds.features}` },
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
          <Button href={finalCtaCopy.secondary.href} variant="secondary" width={142} className={styles.button}>
            {finalCtaCopy.secondary.label}
          </Button>
        </Appear>
      </div>
    </section>
  );
}
