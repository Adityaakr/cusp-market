import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AppErrorBoundary, RESET_SCRIPT } from "@/components/app/AppErrorBoundary";
import { AppShell } from "@/components/app/AppShell";
import { StaleBuildReload } from "@/components/app/StaleBuildReload";
import "@/components/app/theme.css";
import { satoshi } from "./fonts";

export const metadata: Metadata = {
  title: { default: "CUSP app", template: "%s | CUSP app" },
  description: "Call open models through one standard chat-completions API, check every answer's signed receipt in your browser, and run a node to serve them.",
};

/**
 * The app sets in Satoshi, like the website; JetBrains Mono stays for mono labels.
 * Set on :root so the fixed nav, toasts and the wallet modal pick it up too. The app's top bar is
 * shorter than the site's nav, so sticky offsets and anchor scrolling use its height.
 */
const fontVars = `:root{--font-sans:${satoshi.style.fontFamily};--font-display:${satoshi.style.fontFamily};--font-features:normal;--nav-height:var(--app-topbar)}`;

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <style>{fontVars}</style>
      <script dangerouslySetInnerHTML={{ __html: RESET_SCRIPT }} />
      <StaleBuildReload />
      <AppErrorBoundary>
        <AppShell>{children}</AppShell>
      </AppErrorBoundary>
    </>
  );
}
