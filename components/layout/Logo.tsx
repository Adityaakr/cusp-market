/**
 * CUSP logo: four-leaf mark + "CUSP" wordmark in Space Grotesk 700.
 * Mark paths copied (read-only) from the CUSP Framer project's navigation logo.
 */
import { useId } from "react";

export function LogoMark({ size = 27, className }: { size?: number; className?: string }) {
  const id = useId().replace(/:/g, "");
  const leaves = [
    {
      d: "M 9.454 0 L 3.214 6.357 C 3.928 7.371 6.778 8.149 8.865 8.559 C 9.715 8.732 10.586 8.775 11.449 8.688 C 17.454 8.045 20.051 4.778 20.609 3.12 C 14.368 6.449 10.572 2.426 9.455 0 Z",
      g: { x1: 0, y1: 0.506, x2: 1, y2: 0.494 },
    },
    {
      d: "M 17.581 26.733 L 23.823 20.376 C 23.108 19.36 20.258 18.584 18.172 18.172 C 17.322 18 16.451 17.957 15.588 18.044 C 9.584 18.688 6.987 21.955 6.429 23.612 C 12.669 20.284 16.464 24.307 17.581 26.733 Z",
      g: { x1: 1, y1: 0.489, x2: 0, y2: 0.511 },
    },
    {
      d: "M 0 17.609 L 6.411 23.793 C 7.42 23.071 8.172 20.214 8.564 18.123 C 8.729 17.272 8.765 16.401 8.671 15.539 C 7.974 9.54 4.684 6.972 3.021 6.429 C 6.405 12.64 2.417 16.47 0 17.609 Z",
      g: { x1: 0.48, y1: 1, x2: 0.52, y2: 0 },
    },
    {
      d: "M 26.722 9.399 L 20.312 3.214 C 19.302 3.937 18.55 6.794 18.158 8.884 C 17.993 9.735 17.957 10.607 18.051 11.469 C 18.748 17.468 22.038 20.035 23.701 20.579 C 20.317 14.368 24.305 10.538 26.722 9.399 Z",
      g: { x1: 0.48, y1: 0, x2: 0.52, y2: 1 },
    },
  ];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 26.722 26.733"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        {leaves.map((leaf, i) => (
          <linearGradient key={i} id={`${id}-g${i}`} {...leaf.g}>
            <stop offset="0" stopColor="rgb(0,0,0)" />
            <stop offset="1" stopColor="rgba(0,0,0,0.66)" />
          </linearGradient>
        ))}
      </defs>
      {leaves.map((leaf, i) => (
        <path key={i} d={leaf.d} fill={`url(#${id}-g${i})`} />
      ))}
    </svg>
  );
}

export function Wordmark({ size = 16 }: { size?: number }) {
  return (
    <span
      style={{
        fontFamily: "var(--font-display)",
        fontWeight: 700,
        fontSize: size,
        letterSpacing: "-0.04em",
        textTransform: "uppercase",
        lineHeight: 1,
        color: "var(--color-black)",
      }}
    >
      CUSP
    </span>
  );
}
