/**
 * Small pieces shared by the Client Logos, Problem, Features and Use Cases sections.
 * Vectors are copied from the CUSP Framer project (pixel icon set "HOjdxv9pg",
 * section star corners, tag arrows); the Phosphor-style X / minus / check / plus
 * glyphs are redrawn at the template's 1.5px stroke.
 */
import type { CSSProperties, ReactNode } from "react";
import { PlusStarIcon } from "@/components/ui/Icons";
import type { Accent, PixelIconName, Status } from "./content";
import styles from "./parts.module.css";

/* -------------------------------------------------------------- grid frame */

/**
 * The template's "Vertical grid lines" layer: two lines 11px in from the edges of a
 * centred 1440px column, with plus-star marks where they cross the section borders.
 */
export function GridFrame({ corners = "both" }: { corners?: "top" | "bottom" | "both" | "none" }) {
  const top = corners === "top" || corners === "both";
  const bottom = corners === "bottom" || corners === "both";
  return (
    <span className={styles.gridFrame} aria-hidden="true">
      <span className={styles.gridColumn}>
        <span className={`${styles.gridLine} ${styles.gridLineLeft}`} />
        <span className={`${styles.gridLine} ${styles.gridLineRight}`} />
        {top ? (
          <>
            <PlusStarIcon className={`${styles.star} ${styles.starTopLeft}`} />
            <PlusStarIcon className={`${styles.star} ${styles.starTopRight}`} />
          </>
        ) : null}
        {bottom ? (
          <>
            <PlusStarIcon className={`${styles.star} ${styles.starBottomLeft}`} />
            <PlusStarIcon className={`${styles.star} ${styles.starBottomRight}`} />
          </>
        ) : null}
      </span>
    </span>
  );
}

/* -------------------------------------------------------------- pixel icons */

const pixelPaths: Record<PixelIconName, string> = {
  "1": "M3 0h2v2H3zM6 0h2v2H6zM3 6h2v2H3zM0 6h2v2H0zM6 6h2v2H6zM9 6h2v2H9zM3 3h2v2H3zM0 3h2v2H0zM6 3h2v2H6zM9 3h2v2H9zM3 9h2v2H3zM6 9h2v2H6z",
  "2": "M6 0h2v2H6zM3 6h2v2H3zM6 6h2v2H6zM3 3h2v2H3zM0 3h2v2H0zM6 3h2v2H6zM9 3h2v2H9zM3 9h2v2H3z",
  "3": "M3 0h2v2H3zM0 6h2v2H0zM0 9h2v2H0zM6 6h2v2H6zM9 6h2v2H9zM9 9h2v2H9zM3 3h2v2H3zM0 0h2v2H0zM6 3h2v2H6zM9 3h2v2H9zM9 0h2v2H9zM3 9h2v2H3z",
  "4": "M3 6h2v2H3zM0 9h2v2H0zM6 6h2v2H6zM9 9h2v2H9zM3 3h2v2H3zM0 0h2v2H0zM6 3h2v2H6zM9 0h2v2H9z",
};

const accentColor: Record<Accent, string> = {
  black: "var(--color-black)",
  green: "var(--color-green)",
  yellow: "var(--color-yellow)",
  violet: "var(--color-violet)",
  blue: "var(--color-blue)",
  red: "var(--color-red)",
};

export function PixelIcon({
  name,
  accent,
  size = 32,
  className,
}: {
  name: PixelIconName;
  accent: Accent;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 11 11"
      fill={accentColor[accent]}
      shapeRendering="crispEdges"
      aria-hidden="true"
      className={className}
    >
      <path d={pixelPaths[name]} />
    </svg>
  );
}

/* ---------------------------------------------------------------- glyphs */

type GlyphProps = { size?: number; className?: string; style?: CSSProperties };

function Glyph({ size = 20, className, style, children }: GlyphProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      style={style}
    >
      {children}
    </svg>
  );
}

export const XGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M18.75 5.25 5.25 18.75M18.75 18.75 5.25 5.25" />
  </Glyph>
);
export const MinusGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M3.75 12h16.5" />
  </Glyph>
);
export const CheckGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="m3.75 13.5 5.25 5.25 11.25-12" />
  </Glyph>
);
export const PlusGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M3.75 12h16.5M12 3.75v16.5" />
  </Glyph>
);

/** The thin four-point star used as the bullet on the chosen (v3) card, 18x18. */
export function StarBullet({ className }: { className?: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true" className={className}>
      <path
        d="M 12.04 9.218 C 10.639 9.218 9.466 10.408 9.466 11.903 L 9.466 17.782 L 8.944 17.782 L 8.944 11.902 C 8.944 10.407 7.771 9.218 6.338 9.218 L 0.734 9.218 L 0.734 8.674 L 6.338 8.674 C 7.04 8.655 7.706 8.358 8.189 7.848 C 8.671 7.338 8.932 6.657 8.912 5.955 L 8.912 0.109 L 9.466 0.109 L 9.466 5.955 C 9.466 7.45 10.639 8.64 12.039 8.64 L 17.675 8.64 L 17.675 9.218 Z"
        fill="var(--color-text-secondary)"
      />
    </svg>
  );
}

/* ------------------------------------------------------------- status tag */

/** "Planned" / "Roadmap" marker for add-ons that are not live. */
export function StatusTag({ status, className }: { status: Status; className?: string }) {
  return (
    <span className={[styles.status, styles[`status${status}`], className].filter(Boolean).join(" ")}>
      <span className={styles.statusDot} aria-hidden="true" />
      {status}
    </span>
  );
}
