/**
 * Pixel-cluster icons from the template's "Icon Set" (Framer vector set
 * HOjdxv9pg) as placed in the Final CTA, paths copied verbatim. Each is a 40x40
 * grid of 7.273px cells.
 */
import type { SVGProps } from "react";

export type PixelTone = "violet" | "green" | "yellow";
export type PixelShape = "violet" | "violetX" | "green" | "greenPlus" | "yellow";

const tones: Record<PixelShape, PixelTone> = {
  violet: "violet",
  violetX: "violet",
  green: "green",
  greenPlus: "green",
  yellow: "yellow",
};

const paths: Record<PixelShape, string> = {
  violetX:
    "M 10.91 21.82 L 18.183 21.82 L 18.183 29.093 L 10.91 29.093 Z M 0 32.727 L 7.273 32.727 L 7.273 40 L 0 40 Z M 21.818 21.82 L 29.091 21.82 L 29.091 29.093 L 21.818 29.093 Z M 32.727 32.727 L 40 32.727 L 40 40 L 32.727 40 Z M 10.91 10.906 L 18.183 10.906 L 18.183 18.179 L 10.91 18.179 Z M 0 0 L 7.273 0 L 7.273 7.273 L 0 7.273 Z M 21.818 10.906 L 29.091 10.906 L 29.091 18.179 L 21.818 18.179 Z M 32.727 0 L 40 0 L 40 7.273 L 32.727 7.273 Z",
  greenPlus:
    "M 21.818 0 L 29.091 0 L 29.091 7.273 L 21.818 7.273 Z M 10.91 21.82 L 18.183 21.82 L 18.183 29.093 L 10.91 29.093 Z M 21.818 21.82 L 29.091 21.82 L 29.091 29.093 L 21.818 29.093 Z M 10.91 10.906 L 18.183 10.906 L 18.183 18.179 L 10.91 18.179 Z M 0 10.906 L 7.273 10.906 L 7.273 18.179 L 0 18.179 Z M 21.818 10.906 L 29.091 10.906 L 29.091 18.179 L 21.818 18.179 Z M 32.727 10.906 L 40 10.906 L 40 18.179 L 32.727 18.179 Z M 10.91 32.727 L 18.183 32.727 L 18.183 40 L 10.91 40 Z",
  violet:
    "M 10.908 0 L 18.181 0 L 18.181 7.273 L 10.908 7.273 Z M 10.91 21.82 L 18.183 21.82 L 18.183 29.093 L 10.91 29.093 Z M 0 21.82 L 7.273 21.82 L 7.273 29.093 L 0 29.093 Z M 32.727 21.82 L 40 21.82 L 40 29.093 L 32.727 29.093 Z M 10.91 10.906 L 18.183 10.906 L 18.183 18.179 L 10.91 18.179 Z M 21.818 10.906 L 29.091 10.906 L 29.091 18.179 L 21.818 18.179 Z M 32.727 10.906 L 40 10.906 L 40 18.179 L 32.727 18.179 Z M 10.91 32.727 L 18.183 32.727 L 18.183 40 L 10.91 40 Z M 21.818 32.727 L 29.091 32.727 L 29.091 40 L 21.818 40 Z",
  green:
    "M 10.908 0 L 18.181 0 L 18.181 7.273 L 10.908 7.273 Z M 0 21.82 L 7.273 21.82 L 7.273 29.093 L 0 29.093 Z M 0 32.727 L 7.273 32.727 L 7.273 40 L 0 40 Z M 21.818 21.82 L 29.091 21.82 L 29.091 29.093 L 21.818 29.093 Z M 32.727 21.82 L 40 21.82 L 40 29.093 L 32.727 29.093 Z M 32.727 32.727 L 40 32.727 L 40 40 L 32.727 40 Z M 10.91 10.906 L 18.183 10.906 L 18.183 18.179 L 10.91 18.179 Z M 0 0 L 7.273 0 L 7.273 7.273 L 0 7.273 Z M 21.818 10.906 L 29.091 10.906 L 29.091 18.179 L 21.818 18.179 Z M 32.727 10.906 L 40 10.906 L 40 18.179 L 32.727 18.179 Z M 32.727 0 L 40 0 L 40 7.273 L 32.727 7.273 Z M 10.91 32.727 L 18.183 32.727 L 18.183 40 L 10.91 40 Z",
  yellow:
    "M 10.91 21.82 L 18.183 21.82 L 18.183 29.093 L 10.91 29.093 Z M 21.818 21.82 L 29.091 21.82 L 29.091 29.093 L 21.818 29.093 Z M 10.91 10.906 L 18.183 10.906 L 18.183 18.179 L 10.91 18.179 Z M 0 0 L 7.273 0 L 7.273 7.273 L 0 7.273 Z M 21.818 10.906 L 29.091 10.906 L 29.091 18.179 L 21.818 18.179 Z M 32.727 10.906 L 40 10.906 L 40 18.179 L 32.727 18.179 Z M 10.91 32.727 L 18.183 32.727 L 18.183 40 L 10.91 40 Z",
};

const fills: Record<PixelTone, string> = {
  violet: "var(--color-violet)",
  green: "var(--color-green)",
  yellow: "var(--color-yellow)",
};

type PixelIconProps = SVGProps<SVGSVGElement> & { shape: PixelShape; size?: number };

export function PixelIcon({ shape, size = 40, ...props }: PixelIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true" {...props}>
      <path d={paths[shape]} fill={fills[tones[shape]]} />
    </svg>
  );
}
