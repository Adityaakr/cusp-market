/**
 * Remembers the code tab a reader picks (TypeScript, Python, curl, Claude Code...), across every code window on the
 * page, every page and every visit. Picks are kept newest first, so a window shows the newest pick it has a tab for:
 * choosing "Codex" on one page does not lose the "Python" chosen on another. The server and the first render use the
 * first tab, so hydration always matches.
 */
import { useSyncExternalStore } from "react";

const KEY = "cusp.code.tabs";
const NONE: string[] = [];
let picks: string[] | null = null;
const listeners = new Set<() => void>();

const keyOf = (label: string) => label.trim().toLowerCase();

function read(): string[] {
  if (picks) return picks;
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    picks = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 12) : NONE;
  } catch {
    picks = NONE;
  }
  return picks;
}

function subscribe(fn: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    picks = null;
    fn();
  };
  listeners.add(fn);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
}

export function rememberTab(label: string) {
  const k = keyOf(label);
  picks = [k, ...read().filter((x) => x !== k)].slice(0, 12);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(picks));
  } catch {
    /* storage refused: the pick lasts for this visit */
  }
  listeners.forEach((fn) => fn());
}

/** Index of the tab to show for these labels: the reader's newest pick among them, else the first. */
export function pickTab(labels: readonly string[], order: readonly string[]): number {
  const keys = labels.map(keyOf);
  for (const p of order) {
    const i = keys.indexOf(p);
    if (i >= 0) return i;
  }
  return 0;
}

export function useRememberedTab(labels: readonly string[]): number {
  const order = useSyncExternalStore(subscribe, read, () => NONE);
  return pickTab(labels, order);
}
