"use client";

/**
 * App theme, set as data-app-theme on <html>. Light (paper and ink) is the default; dark is opt-in from the toggle, and
 * "system" follows the OS only when chosen. The choice is stored in this browser.
 */
import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
const KEY = "cusp.app.theme";

export type ThemePref = "light" | "dark" | "system";
const EVENT = "cusp:theme";

function readPref(): ThemePref {
  try {
    const p = localStorage.getItem(KEY);
    return p === "dark" || p === "system" ? p : "light";
  } catch {
    return "light";
  }
}

function resolve(p: ThemePref): "light" | "dark" {
  if (p !== "system") return p;
  return typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function apply(p: ThemePref, animate = false) {
  const html = document.documentElement;
  if (animate) {
    html.setAttribute("data-app-theme-switching", "");
    window.setTimeout(() => html.removeAttribute("data-app-theme-switching"), 260);
  }
  html.setAttribute("data-app-theme", resolve(p));
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

export function useTheme() {
  const pref = useSyncExternalStore(subscribe, readPref, () => "light" as ThemePref);
  // Until mounted, render as the server did (light); then follow the stored preference.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const resolved = mounted ? resolve(pref) : "light";
  const setPref = useCallback((p: ThemePref) => {
    try {
      localStorage.setItem(KEY, p);
    } catch {}
    apply(p, true);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return { pref, resolved, setPref };
}

/** Keeps <html> in step while the app is mounted (client navigation, system changes) and clears it on leaving. */
export function ThemeController() {
  useLayoutEffect(() => {
    apply(readPref());
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const onSystem = () => readPref() === "system" && apply("system", true);
    mq.addEventListener("change", onSystem);
    return () => {
      mq.removeEventListener("change", onSystem);
      document.documentElement.removeAttribute("data-app-theme");
    };
  }, []);
  return null;
}

export function ThemeToggle({ className }: { className?: string }) {
  const { resolved, setPref } = useTheme();
  const dark = resolved === "dark";
  return (
    <button type="button" className={className} onClick={() => setPref(dark ? "light" : "dark")} aria-label={dark ? "Switch to light theme" : "Switch to dark theme"} title={dark ? "Light theme" : "Dark theme"}>
      {dark ? (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      ) : (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M13.5 9.6A5.5 5.5 0 0 1 6.4 2.5a5.5 5.5 0 1 0 7.1 7.1Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
      )}
    </button>
  );
}
