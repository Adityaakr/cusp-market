/**
 * Pixel icons.
 * - `PixelIcon`: the template's 11x11 "Icon Set" (vector set HOjdxv9pg, items 1-4),
 *   paths copied verbatim. Rendered at 32px in cards and 16px in toolbars.
 * - `PxGlyph`: the 5x5 pattern glyphs drawn in the CUSP mockups (same grammar as the
 *   mockup sources' px.js: rows of 0/1, "2" for a half-opacity cell).
 */
import type { CSSProperties } from "react";

const SET: Record<1 | 2 | 3 | 4, string> = {
  1: "M 3 0 L 5 0 L 5 2 L 3 2 Z M 6 0 L 8 0 L 8 2 L 6 2 Z M 3 6 L 5 6 L 5 8 L 3 8 Z M 0 6 L 2 6 L 2 8 L 0 8 Z M 6 6 L 8 6 L 8 8 L 6 8 Z M 9 6 L 11 6 L 11 8 L 9 8 Z M 3 3 L 5 3 L 5 5 L 3 5 Z M 0 3 L 2 3 L 2 5 L 0 5 Z M 6 3 L 8 3 L 8 5 L 6 5 Z M 9 3 L 11 3 L 11 5 L 9 5 Z M 3 9 L 5 9 L 5 11 L 3 11 Z M 6 9 L 8 9 L 8 11 L 6 11 Z",
  2: "M 6 0 L 8 0 L 8 2 L 6 2 Z M 3 6 L 5 6 L 5 8 L 3 8 Z M 6 6 L 8 6 L 8 8 L 6 8 Z M 3 3 L 5 3 L 5 5 L 3 5 Z M 0 3 L 2 3 L 2 5 L 0 5 Z M 6 3 L 8 3 L 8 5 L 6 5 Z M 9 3 L 11 3 L 11 5 L 9 5 Z M 3 9 L 5 9 L 5 11 L 3 11 Z",
  3: "M 3 0 L 5 0 L 5 2 L 3 2 Z M 0 6 L 2 6 L 2 8 L 0 8 Z M 0 9 L 2 9 L 2 11 L 0 11 Z M 6 6 L 8 6 L 8 8 L 6 8 Z M 9 6 L 11 6 L 11 8 L 9 8 Z M 9 9 L 11 9 L 11 11 L 9 11 Z M 3 3 L 5 3 L 5 5 L 3 5 Z M 0 0 L 2 0 L 2 2 L 0 2 Z M 6 3 L 8 3 L 8 5 L 6 5 Z M 9 3 L 11 3 L 11 5 L 9 5 Z M 9 0 L 11 0 L 11 2 L 9 2 Z M 3 9 L 5 9 L 5 11 L 3 11 Z",
  4: "M 3 6 L 5 6 L 5 8 L 3 8 Z M 0 9 L 2 9 L 2 11 L 0 11 Z M 6 6 L 8 6 L 8 8 L 6 8 Z M 9 9 L 11 9 L 11 11 L 9 11 Z M 3 3 L 5 3 L 5 5 L 3 5 Z M 0 0 L 2 0 L 2 2 L 0 2 Z M 6 3 L 8 3 L 8 5 L 6 5 Z M 9 0 L 11 0 L 11 2 L 9 2 Z",
};

export type PixelIconName = keyof typeof SET;

/** Template accent colours used for the pixel icons. */
export const pixelTone = {
  violet: "var(--color-violet)",
  blue: "var(--color-blue)",
  green: "var(--color-green)",
  yellow: "var(--color-yellow)",
  black: "var(--color-black)",
} as const;

export function PixelIcon({
  name,
  size = 32,
  color = "currentColor",
  className,
}: {
  name: PixelIconName;
  size?: number;
  color?: string;
  className?: string;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 11 11" fill="none" aria-hidden="true" className={className}>
      <path d={SET[name]} fill={color} shapeRendering="crispEdges" />
    </svg>
  );
}

/** 5x5 mockup glyphs, keyed by what they stand for in the CUSP mockups. */
export const glyphs = {
  register: "10101/01010/10101/01010/10101",
  bond: "11011/10001/00100/10001/11011",
  sell: "00100/01110/11111/00100/00100",
  escrow: "10001/01010/00100/01010/10001",
  demo: "10101/01010/11111/01010/10101",
} as const;

export function PxGlyph({
  pattern,
  color,
  cell = 2.5,
  gap = 0.75,
  style,
}: {
  pattern: string;
  color: string;
  cell?: number;
  gap?: number;
  style?: CSSProperties;
}) {
  const rows = pattern.split("/");
  const step = cell + gap;
  return (
    <svg
      width={rows[0].length * step}
      height={rows.length * step}
      viewBox={`0 0 ${rows[0].length * step} ${rows.length * step}`}
      aria-hidden="true"
      style={{ display: "inline-block", flex: "none", ...style }}
    >
      {rows.flatMap((row, y) =>
        [...row].map((v, x) =>
          v === "0" ? null : (
            <rect
              key={`${x}-${y}`}
              x={x * step}
              y={y * step}
              width={cell}
              height={cell}
              fill={color}
              opacity={v === "2" ? 0.45 : 1}
            />
          ),
        ),
      )}
    </svg>
  );
}
