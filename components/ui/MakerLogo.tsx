/**
 * The maker's logo beside a model name: a self-hosted SVG or 64 px PNG (public/logos/makers/), or a neutral monogram
 * for a community model, whose handle has no maker logo. The maker's name is the alt text. lib/cusp/makers.ts maps model ids to makers.
 */
import type React from "react";
import { makerOf } from "@/lib/cusp/makers";
import styles from "./MakerLogo.module.css";

export function MakerLogo({ id, author, size = 20, className }: { id: string; author?: string | null; size?: 20 | 22 | 24; className?: string }) {
  const m = makerOf(id, author);
  const cls = [styles.logo, className].filter(Boolean).join(" ");
  if (m.logo) {
    // eslint-disable-next-line @next/next/no-img-element -- a tiny static file, no optimisation to do
    return <img src={m.logo} alt={m.name} title={m.name} width={size} height={size} className={m.logo.endsWith(".png") ? `${cls} ${styles.raster}` : cls} loading="lazy" decoding="async" />;
  }
  return (
    <span role="img" aria-label={m.name} title={m.name} className={`${cls} ${styles.mono}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}>
      {m.initials}
    </span>
  );
}

/** The maker's logo, then whatever names the model (its name, or a name and id stacked), on one line. */
export function ModelLabel({ id, author, size = 20, children }: { id: string; author?: string | null; size?: 20 | 22 | 24; children: React.ReactNode }) {
  return (
    <span className={styles.label}>
      <MakerLogo id={id} author={author} size={size} />
      {children}
    </span>
  );
}
