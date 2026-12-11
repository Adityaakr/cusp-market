/**
 * Logo ticker (template "Client Logo Section", a Framer Ticker: speed 20, gap 40,
 * 45px tall, 25% edge fade, no hover slow-down).
 * Pure CSS marquee: the list renders twice and slides by half the track (one list),
 * at the template's 20px per second. With reduced motion the row stays still.
 * Logos are official files shown in grey for identification only (no endorsement).
 */
import type { CSSProperties } from "react";
import { clientLogos } from "./content";
import styles from "./ClientLogos.module.css";

const GAP = 50;
const SPEED = 20; // px per second
/** Rough width of a text label set beside a mark (Satoshi Bold 16px). */
const textWidth = (text: string) => 10 + text.length * 9;

export function LogoTicker() {
  const logos = clientLogos.logos;
  const listWidth = logos.reduce((sum, l) => sum + l.width + (l.text ? textWidth(l.text) : 0) + GAP, 0);
  const style = { "--logo-gap": `${GAP}px`, "--ticker-duration": `${Math.round(listWidth / SPEED)}s` } as CSSProperties;
  return (
    <div className={styles.ticker}>
      <ul className={styles.track} style={style} aria-label="Inference providers and Solana infrastructure CUSP works with">
        {[0, 1].map((copy) =>
          logos.map((logo) => (
            <li key={`${copy}-${logo.name}`} className={styles.logo} aria-hidden={copy === 1 ? true : undefined}>
              {/* Plain <img>: small static SVG files, no optimisation needed. */}
              <img
                src={logo.src}
                alt={copy === 0 && !logo.text ? logo.name : ""}
                width={logo.width}
                height={logo.height}
                draggable={false}
              />
              {logo.text ? <span className={styles.logoText}>{logo.text}</span> : null}
            </li>
          )),
        )}
      </ul>
    </div>
  );
}
