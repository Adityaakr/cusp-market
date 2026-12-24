"use client";

/**
 * A tab opened before a deploy asks for script chunks the new deploy no longer serves. When an app chunk fails to
 * load, reload once so the page picks up the current build, at most once a minute so a real outage cannot loop.
 */
import { useEffect } from "react";

const KEY = "cusp.staleReloadAt";
const COUNT = "cusp.staleReloads";

/** At most three reloads a tab session, five minutes apart, so a real outage can never become a reload loop. */
function reloadOnce() {
  try {
    const last = Number(window.sessionStorage.getItem(KEY) ?? 0);
    const count = Number(window.sessionStorage.getItem(COUNT) ?? 0);
    if (Date.now() - last < 300_000 || count >= 3) return;
    window.sessionStorage.setItem(KEY, String(Date.now()));
    window.sessionStorage.setItem(COUNT, String(count + 1));
  } catch {
    return;
  }
  window.location.reload();
}

export function StaleBuildReload() {
  useEffect(() => {
    const onError = (e: Event) => {
      const el = e.target as (HTMLScriptElement & HTMLLinkElement) | null;
      const src = el && "tagName" in el ? (el.tagName === "SCRIPT" ? el.src : el.tagName === "LINK" ? el.href : "") : "";
      if (src && src.includes("/_next/static/")) reloadOnce();
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      const r = e.reason as { name?: string; message?: string } | undefined;
      if (r && (r.name === "ChunkLoadError" || /Loading (CSS )?chunk|dynamically imported module|Failed to load chunk/i.test(r.message ?? ""))) reloadOnce();
    };
    window.addEventListener("error", onError, true);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError, true);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}
