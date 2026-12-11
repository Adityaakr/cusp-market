/**
 * Client Logos section (template section lHJmZ_eYw), rebuilt for CUSP.
 * CUSP has no customers to show, so, as in the CUSP Framer project, the row lists the
 * Solana rails and standards CUSP builds on (all named in the product doc's stack).
 * The wordmarks are generic glyphs drawn for the Framer project, not official brand marks.
 */
import { Section } from "@/components/ui/Section";
import { sectionIds } from "@/lib/site";
import { clientLogos } from "./story/content";
import { LogoTicker } from "./story/LogoTicker";
import { GridFrame } from "./story/parts";
import styles from "./story/ClientLogos.module.css";

export function ClientLogos() {
  return (
    <Section id={sectionIds.clientLogos} label="Built on" bare lines="all" className={styles.shell} innerClassName={styles.inner}>
      <GridFrame corners="none" />
      <div className={styles.content}>
        <p className={`t-body-15 ${styles.label}`}>{clientLogos.label}</p>
        <LogoTicker />
      </div>
    </Section>
  );
}
