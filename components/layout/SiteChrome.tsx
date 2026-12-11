"use client";

/**
 * Renders the marketing site's chrome (navigation, footer) everywhere except
 * the product app under /app, which has its own navigation.
 */
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

export function SiteChrome({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/app" || pathname?.startsWith("/app/")) return null;
  return <>{children}</>;
}
