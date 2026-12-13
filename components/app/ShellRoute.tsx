"use client";

/**
 * Block and provider pages are prerendered once, as a shell at `/app/blocks/_` and `/app/providers/_`, and
 * next.config.ts rewrites every other id to that shell. The server never renders per id, so these pages cost a
 * static file instead of a server render. The id comes from the browser URL after mount: the prerendered HTML
 * holds only the loading state, which is what the views show first anyway, so hydration always matches.
 */
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { idFromPathname } from "@/lib/cusp/route-id";
import { BlockLoading, BlockView } from "./block/BlockView";
import { ProviderLoading, ProviderTrustView } from "./providers/ProviderTrustView";

export function ShellRoute({ kind }: { kind: "block" | "provider" }) {
  const pathname = usePathname();
  const [id, setId] = useState<string | null>(null);
  useEffect(() => setId(idFromPathname(pathname)), [pathname]);

  if (kind === "block") return id === null ? <BlockLoading /> : <BlockView key={id} id={id} />;
  return id === null ? <ProviderLoading /> : <ProviderTrustView key={id} id={id} />;
}
