/**
 * Icon set traced from the Verseo Framer template (paths copied verbatim).
 * All icons are decorative unless a `title` is passed.
 */
import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { title?: string };

/**
 * Paths of the icons a page repeats by the hundred (frame stars, card brackets), defined once per document. The
 * icons reference them with <use>, which keeps each copy to a few bytes of HTML and RSC payload; `currentColor`
 * still comes from each icon. Rendered once, in the root layout.
 */
export function IconSprite() {
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: "absolute", overflow: "hidden" }}>
      <defs>
        <symbol id="cusp-i-plus-star" viewBox="0 0 17 17">
          <path d="M 9 3 C 9 5.711 10.789 8 13.5 8 L 17 8 L 17 9 L 13.5 9 C 10.789 9 9 11.289 9 14 L 9 17 L 8 17 L 8 14 C 8 11.289 6.211 9 3.5 9 L 0 9 L 0 8 L 3 8 C 5.711 8 8 6.211 8 3.5 L 8 0 L 9 0 Z" fill="currentColor" />
        </symbol>
        <symbol id="cusp-i-corner-bracket" viewBox="0 0 10 10.5" overflow="visible">
          <path d="M 1 3.5 C 1 6.512 2.988 9.5 6 9.5 L 10 9.5 L 10 10.5 L 6.118 10.5 C 4.612 10.5 1.678 10.5 0.043 10.5 C -0.024 8.625 0.008 5.506 0.008 4 L 0.025 0 L 1 0 Z" fill="currentColor" />
        </symbol>
      </defs>
    </svg>
  );
}

function a11y(title?: string) {
  return title ? { role: "img", "aria-label": title } : { "aria-hidden": true as const };
}

/** 4-point "plus star" used at frame corners (17x17). Drawn from the shared sprite: see IconSprite. */
export function PlusStarIcon({ title, ...props }: IconProps) {
  return (
    <svg width="17" height="17" viewBox="0 0 17 17" fill="none" {...a11y(title)} {...props}>
      <use href="#cusp-i-plus-star" />
    </svg>
  );
}

/** Circle with a 4-point star, placed at the hero text block corners (36x36). */
export function CircleStarIcon({ title, ...props }: IconProps) {
  return (
    <svg width="36" height="36" viewBox="0 0 36 36" fill="none" {...a11y(title)} {...props}>
      <circle cx="18" cy="18" r="17.5" fill="var(--color-main-grey)" stroke="var(--color-border)" />
      <path
        d="M 18.5 12.5 C 18.5 15.211 20.289 17.5 23 17.5 L 26.5 17.5 L 26.5 18.5 L 23 18.5 C 20.289 18.5 18.5 20.789 18.5 23.5 L 18.5 26.5 L 17.5 26.5 L 17.5 23.5 C 17.5 20.789 15.711 18.5 13 18.5 L 9.5 18.5 L 9.5 17.5 L 12.5 17.5 C 15.211 17.5 17.5 15.711 17.5 13 L 17.5 9.5 L 18.5 9.5 Z"
        fill="var(--color-text-muted)"
      />
    </svg>
  );
}

/** Rounded corner bracket used on footer panels (10x10.5). Drawn from the shared sprite: see IconSprite. */
export function CornerBracketIcon({ title, ...props }: IconProps) {
  return (
    <svg width="10" height="10.5" viewBox="0 0 10 10.5" fill="none" {...a11y(title)} {...props}>
      <use href="#cusp-i-corner-bracket" />
    </svg>
  );
}

/** Two-sparkle icon from the hero input card (9x9). */
export function SparkleIcon({ title, ...props }: IconProps) {
  return (
    <svg width="9" height="9" viewBox="0 0 9 9" fill="none" {...a11y(title)} {...props}>
      <path
        d="M 2.499 0.327 C 2.576 0.13 2.767 0 2.979 0 C 3.191 0 3.381 0.13 3.459 0.327 L 3.991 1.677 C 4.043 1.81 4.148 1.915 4.282 1.968 L 5.632 2.5 C 5.829 2.577 5.958 2.768 5.958 2.98 C 5.958 3.192 5.829 3.382 5.632 3.46 L 4.282 3.992 C 4.149 4.044 4.044 4.15 3.992 4.283 L 3.459 5.633 C 3.381 5.83 3.191 5.959 2.979 5.959 C 2.767 5.959 2.576 5.83 2.499 5.633 L 1.967 4.283 C 1.914 4.15 1.809 4.045 1.677 3.993 L 0.327 3.46 C 0.13 3.382 0 3.192 0 2.98 C 0 2.768 0.13 2.577 0.327 2.5 L 1.677 1.968 C 1.809 1.915 1.914 1.81 1.967 1.678 Z"
        fill="currentColor"
      />
      <path
        transform="translate(5 5) scale(0.6)"
        d="M 2.499 0.327 C 2.576 0.13 2.767 0 2.979 0 C 3.191 0 3.381 0.13 3.459 0.327 L 3.991 1.677 C 4.043 1.81 4.148 1.915 4.282 1.968 L 5.632 2.5 C 5.829 2.577 5.958 2.768 5.958 2.98 C 5.958 3.192 5.829 3.382 5.632 3.46 L 4.282 3.992 C 4.149 4.044 4.044 4.15 3.992 4.283 L 3.459 5.633 C 3.381 5.83 3.191 5.959 2.979 5.959 C 2.767 5.959 2.576 5.83 2.499 5.633 L 1.967 4.283 C 1.914 4.15 1.809 4.045 1.677 3.993 L 0.327 3.46 C 0.13 3.382 0 3.192 0 2.98 C 0 2.768 0.13 2.577 0.327 2.5 L 1.677 1.968 C 1.809 1.915 1.914 1.81 1.967 1.678 Z"
        fill="currentColor"
        opacity="0.4"
      />
    </svg>
  );
}

/** Five-bar waveform glyph (inside the 28px black voice button). */
export function WaveformIcon({ title, ...props }: IconProps) {
  const bars = [4.6, 11.4, 16, 11.4, 4.6];
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" {...a11y(title)} {...props}>
      {bars.map((h, i) => (
        <rect key={i} x={1 + i * 3} y={(16 - h) / 2} width="1.6" height={h} rx="0.8" fill="currentColor" />
      ))}
    </svg>
  );
}

/** 3x3 dot grid used as the tab icon in the hero input card (11x11). */
export function DotGridIcon({ title, ...props }: IconProps) {
  const cells = [0, 4, 8];
  return (
    <svg width="11" height="11" viewBox="0 0 11 11" fill="none" {...a11y(title)} {...props}>
      {cells.flatMap((y) =>
        cells.map((x) => <rect key={`${x}-${y}`} x={x} y={y} width="3" height="3" rx="0.5" fill="currentColor" />),
      )}
    </svg>
  );
}

/** Two-line hamburger (24x24). */
export function HamburgerIcon({ title, ...props }: IconProps) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" {...a11y(title)} {...props}>
      <rect x="3" y="8" width="18" height="1.5" rx="0.75" fill="currentColor" />
      <rect x="3" y="14.5" width="18" height="1.5" rx="0.75" fill="currentColor" />
    </svg>
  );
}

/** Close X (24x24). */
export function CloseIcon({ title, ...props }: IconProps) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" {...a11y(title)} {...props}>
      <rect x="5.4" y="4.34" width="20" height="1.5" rx="0.75" transform="rotate(45 5.4 4.34)" fill="currentColor" />
      <rect x="4.34" y="18.6" width="20" height="1.5" rx="0.75" transform="rotate(-45 4.34 18.6)" fill="currentColor" />
    </svg>
  );
}
