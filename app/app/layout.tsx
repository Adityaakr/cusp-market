import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app/AppShell";
import { satoshi } from "./fonts";

export const metadata: Metadata = {
  title: { default: "CUSP app: market", template: "%s · CUSP app" },
  description: "Reserve inference capacity from bonded providers, redeem it through the gateway, and check every provider's record before you pay.",
};

/**
 * The app sets in Satoshi, like the website; JetBrains Mono stays for mono labels.
 * Set on :root so the fixed nav, toasts and the wallet modal pick it up too.
 */
const fontVars = `:root{--font-sans:${satoshi.style.fontFamily};--font-display:${satoshi.style.fontFamily};--font-features:normal}`;

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <style>{fontVars}</style>
      <AppShell>{children}</AppShell>
    </>
  );
}
