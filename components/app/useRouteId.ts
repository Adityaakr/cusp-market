"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { idFromPathname } from "@/lib/cusp/route-id";

/**
 * The id in the browser URL for a page served from a prerendered `_` shell. The shell's HTML was rendered for `_`, so
 * the real id is read only after hydration: reading it during the first render made the client's text differ from
 * the server's (React error #418). Until then `ready` is false and the page shows its loading state.
 */
export function useRouteId(n = 1): { id: string | null; ready: boolean } {
  const pathname = usePathname();
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return { id: ready ? idFromPathname(pathname, n) : null, ready };
}

/** True once the component has hydrated: for text that depends on the browser URL. */
export function useHydrated(): boolean {
  const [h, setH] = useState(false);
  useEffect(() => setH(true), []);
  return h;
}
