/** "[ label ]" eyebrow in the template's Subtitle style (brackets with a 6px gap). */
import type { ReactNode } from "react";

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p
      className={["t-subtitle", className].filter(Boolean).join(" ")}
      style={{ display: "inline-flex", gap: 6, alignItems: "center" }}
    >
      <span aria-hidden="true">[</span>
      <span>{children}</span>
      <span aria-hidden="true">]</span>
    </p>
  );
}
