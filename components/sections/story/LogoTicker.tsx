/**
 * Logo ticker (template "Client Logo Section", a Framer Ticker: speed 20, gap 40,
 * 10px vertical padding, 25% edge fade, no hover slow-down).
 * Pure CSS marquee: the list renders twice and slides by one list width.
 * With reduced motion the row stays still.
 */
import { clientLogos } from "./content";
import styles from "./ClientLogos.module.css";

export function LogoTicker() {
  const logos = clientLogos.logos;
  return (
    <div className={styles.ticker}>
      <ul className={styles.track} aria-label="Rails and standards CUSP builds on">
        {[0, 1].map((copy) =>
          logos.map((logo) => (
            <li key={`${copy}-${logo.name}`} className={styles.logo} aria-hidden={copy === 1 ? true : undefined}>
              {/* Plain <img>: tiny static SVG wordmarks, no optimisation needed. */}
              <img src={logo.src} alt={copy === 0 ? logo.name : ""} width={84} height={25} draggable={false} />
            </li>
          )),
        )}
      </ul>
    </div>
  );
}
