/**
 * The logo strip under the hero: open-weight inference providers and the Solana stack, with their official files in
 * one ink (public/logos/SOURCES.md). Identification only; none of them is a partner, upstream or endorser.
 */
import { clientLogos } from "@/components/sections/story/content";
import { sectionIds } from "@/lib/site";
import styles from "./Strip.module.css";

export function Strip() {
  return (
    <section className={styles.strip} id={sectionIds.clientLogos} aria-label={clientLogos.label}>
      <div className={styles.inner}>
        <p className={styles.label}>{clientLogos.label}</p>
        <ul className={styles.logos}>
          {clientLogos.logos.map((l) => (
            <li key={l.name}>
              <img src={l.src} alt={l.text ? "" : l.name} width={l.width} height={l.height} draggable={false} />
              {l.text ? <span>{l.text}</span> : null}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
