"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** How close to the bottom, in pixels, still counts as "at the bottom". */
const NEAR = 48;
/** How long after an answer ends its last rows (the receipt line, the timing ruler) are still followed into view. */
const SETTLE_MS = 1500;

/**
 * Keeps the newest part of the chat in view while it streams, the way a reader expects: the page follows the answer
 * only while the reader is at the bottom. Scrolling up to read stops it; scrolling back down, `jump` or `follow` (a new
 * message) starts it again, and `away` says when the reader is up the page so it can offer a way back.
 *
 * The page scrolls as a whole, so "the bottom" is where the bottom of `col` (the chat column, whose last child is the
 * docked composer) meets the bottom of the window: the composer then sits exactly where it sticks, so following never
 * moves it, and nothing of the answer is hidden under it. A follow is one instant scroll, made when `col` changes size,
 * after layout and before paint, so text never jumps a frame late and never races a smooth scroll or the reader's own.
 * It follows only while `streaming` (and briefly after): opening Routing or typing a long message moves nothing.
 */
export function useStickToBottom(col: RefObject<HTMLElement | null>, streaming: boolean) {
  const following = useRef(true);
  // Until when growth is followed: open-ended while an answer streams, then a moment for its last rows.
  const until = useRef(0);
  useEffect(() => {
    until.current = streaming ? Infinity : performance.now() + SETTLE_MS;
  }, [streaming]);
  // The position the last follow scrolled to: its scroll event is ours, not the reader's.
  const expected = useRef<number | null>(null);
  const lastY = useRef(0);
  const [away, setAway] = useState(false);

  const target = useCallback((): number | null => {
    const el = col.current;
    if (!el) return null;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    return Math.max(0, Math.min(max, Math.round(window.scrollY + el.getBoundingClientRect().bottom - window.innerHeight)));
  }, [col]);

  const pin = useCallback(() => {
    if (!following.current || performance.now() > until.current) return;
    const t = target();
    if (t == null || Math.abs(window.scrollY - t) < 1) return;
    expected.current = t;
    window.scrollTo({ top: t, behavior: "instant" });
  }, [target]);

  useEffect(() => {
    const onScroll = () => {
      const y = window.scrollY;
      if (expected.current != null && Math.abs(y - expected.current) < 2) {
        expected.current = null;
        lastY.current = y;
        return;
      }
      const t = target();
      if (t == null) return;
      if (t - y <= NEAR) following.current = true;
      else if (y < lastY.current - 1) following.current = false;
      lastY.current = y;
      setAway(!following.current && t - y > NEAR);
    };
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(pin);
    };
    const ro = new ResizeObserver(pin);
    if (col.current) ro.observe(col.current);
    lastY.current = window.scrollY;
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
    };
  }, [col, pin, target]);

  /** Follow again from now on, starting at once (a new message was sent). */
  const follow = useCallback(() => {
    following.current = true;
    until.current = Infinity;
    setAway(false);
    requestAnimationFrame(pin);
  }, [pin]);

  /** The reader asked for the latest: glide down, then keep following. */
  const jump = useCallback(() => {
    const t = target();
    following.current = true;
    setAway(false);
    if (t == null) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: t, behavior: reduce ? "instant" : "smooth" });
  }, [target]);

  return { away, follow, jump };
}
