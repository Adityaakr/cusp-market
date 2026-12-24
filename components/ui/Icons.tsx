/**
 * Interface icons: the menu toggle. Decorative unless a `title` is passed.
 */
import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { title?: string };

function a11y(title?: string) {
  return title ? { role: "img", "aria-label": title } : { "aria-hidden": true as const };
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
