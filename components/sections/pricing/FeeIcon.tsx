/**
 * Price card icons from the template's "Icon Set" vector set (HOjdxv9pg),
 * paths copied verbatim: an 11x11 grid of 2px cells, drawn at 32px.
 * Resale = lrDLDiMv1, Primary sale = IchIL5vgx, Data feeds = mOPmHykVZ.
 */
import type { PixelTone } from "../market/PixelIcon";

const paths: Record<PixelTone, string> = {
  violet:
    "M 3 6 L 5 6 L 5 8 L 3 8 Z M 0 9 L 2 9 L 2 11 L 0 11 Z M 6 6 L 8 6 L 8 8 L 6 8 Z M 9 9 L 11 9 L 11 11 L 9 11 Z M 3 3 L 5 3 L 5 5 L 3 5 Z M 0 0 L 2 0 L 2 2 L 0 2 Z M 6 3 L 8 3 L 8 5 L 6 5 Z M 9 0 L 11 0 L 11 2 L 9 2 Z",
  green:
    "M 3 0 L 5 0 L 5 2 L 3 2 Z M 0 6 L 2 6 L 2 8 L 0 8 Z M 0 9 L 2 9 L 2 11 L 0 11 Z M 6 6 L 8 6 L 8 8 L 6 8 Z M 9 6 L 11 6 L 11 8 L 9 8 Z M 9 9 L 11 9 L 11 11 L 9 11 Z M 3 3 L 5 3 L 5 5 L 3 5 Z M 0 0 L 2 0 L 2 2 L 0 2 Z M 6 3 L 8 3 L 8 5 L 6 5 Z M 9 3 L 11 3 L 11 5 L 9 5 Z M 9 0 L 11 0 L 11 2 L 9 2 Z M 3 9 L 5 9 L 5 11 L 3 11 Z",
  yellow:
    "M 6 0 L 8 0 L 8 2 L 6 2 Z M 3 6 L 5 6 L 5 8 L 3 8 Z M 6 6 L 8 6 L 8 8 L 6 8 Z M 3 3 L 5 3 L 5 5 L 3 5 Z M 0 3 L 2 3 L 2 5 L 0 5 Z M 6 3 L 8 3 L 8 5 L 6 5 Z M 9 3 L 11 3 L 11 5 L 9 5 Z M 3 9 L 5 9 L 5 11 L 3 11 Z",
};

export function FeeIcon({ tone }: { tone: PixelTone }) {
  return (
    <svg width="32" height="32" viewBox="0 0 11 11" fill="none" aria-hidden="true">
      <path d={paths[tone]} fill={`var(--color-${tone})`} />
    </svg>
  );
}
