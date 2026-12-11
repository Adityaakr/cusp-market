/**
 * Client Logos section (template section lHJmZ_eYw), rebuilt for CUSP.
 * CUSP has no customers to show, so the row lists, with their official logos, the
 * inference providers serving open-weight models and the Solana infrastructure CUSP
 * works with. The label says "works with": none of them is a partner or endorser.
 */
import { Section } from "@/components/ui/Section";
import { sectionIds } from "@/lib/site";
import { clientLogos } from "./story/content";
import { LogoTicker } from "./story/LogoTicker";
import { GridFrame } from "./story/parts";
import styles from "./story/ClientLogos.module.css";

export function ClientLogos() {
  return (
    <Section id={sectionIds.clientLogos} label="Works with" bare lines="all" className={styles.shell} innerClassName={styles.inner}>
      <GridFrame corners="none" />
      <div className={styles.content}>
        <p className={`t-body-15 ${styles.label}`}>{clientLogos.label}</p>
        <LogoTicker />
      </div>
    </Section>
  );
}
