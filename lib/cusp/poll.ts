/**
 * Keeps a live page up to date: runs a read again `everyMs` after the last one finished, so slow answers never pile up.
 * A hidden tab stops asking and asks once as soon as it is looked at again (or the network is back). Failures back off
 * up to a minute, and a page nobody has touched for five minutes asks four times less often.
 */
export interface PollWindow {
  addEventListener(type: string, fn: () => void, opts?: { passive?: boolean }): void;
  removeEventListener(type: string, fn: () => void): void;
  document: { visibilityState: string; addEventListener(type: string, fn: () => void): void; removeEventListener(type: string, fn: () => void): void };
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(t: unknown): void;
}

export const IDLE_AFTER_MS = 5 * 60_000;
export const MAX_BACKOFF_MS = 60_000;

/** `run` resolves to false when the read failed. Returns a function that stops it. */
export function poll(run: () => Promise<boolean>, everyMs: number, w: PollWindow, now: () => number = Date.now): () => void {
  let timer: unknown;
  let failures = 0;
  let busy = false;
  let again = false;
  let stopped = false;
  let touched = now();
  let startedAt = now();

  const visible = () => w.document.visibilityState !== "hidden";
  const delay = () => {
    const idle = now() - touched > IDLE_AFTER_MS ? 4 : 1;
    return failures ? Math.max(everyMs * idle, Math.min(MAX_BACKOFF_MS, everyMs * 2 ** failures)) : everyMs * idle;
  };
  const schedule = (ms: number) => {
    w.clearTimeout(timer);
    if (!stopped && visible()) timer = w.setTimeout(() => void tick(), ms);
  };
  const tick = async () => {
    if (stopped || !visible()) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    startedAt = now();
    const ok = await run().catch(() => false);
    busy = false;
    failures = ok ? 0 : failures + 1;
    schedule(again ? 0 : delay());
    again = false;
  };
  const back = () => {
    touched = now();
    // Focus and visibility events arrive together; one read answers both.
    if (visible() && now() - startedAt > 1000) schedule(0);
  };
  const seen = () => {
    const idle = now() - touched > IDLE_AFTER_MS;
    touched = now();
    if (idle) schedule(0);
  };

  w.document.addEventListener("visibilitychange", back);
  w.addEventListener("focus", back);
  w.addEventListener("online", back);
  for (const e of ["pointermove", "keydown", "scroll"]) w.addEventListener(e, seen, { passive: true });
  schedule(everyMs);
  return () => {
    stopped = true;
    w.clearTimeout(timer);
    w.document.removeEventListener("visibilitychange", back);
    w.removeEventListener("focus", back);
    w.removeEventListener("online", back);
    for (const e of ["pointermove", "keydown", "scroll"]) w.removeEventListener(e, seen);
  };
}

/** "Updated 4s ago", as text: to the second for the first minute. */
export function updatedText(at: number | undefined, now: number): string | null {
  if (!at) return null;
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 2 ? "Updated just now" : s < 60 ? `Updated ${s}s ago` : `Updated ${Math.floor(s / 60)}m ago`;
}
