"use client";

/**
 * Scroll-scrubbed cloud image sequence (the template's ScrollSequence component).
 * 24 frames from the template (public/template/clouds, see public/template/SOURCES.md)
 * are drawn to a canvas with object-fit: cover. The frame index follows the scroll
 * progress of the hero's scroll area. With reduced motion, frame 0 stays still.
 */
import { useMotionValueEvent, useReducedMotion, useScroll, type MotionValue } from "motion/react";
import { useEffect, useRef, type RefObject } from "react";

const FRAME_COUNT = 24;
const frameSrc = (i: number) => `/template/clouds/frame-${String(i).padStart(2, "0")}.jpg`;

type CloudSequenceProps = {
  /** Element whose scroll progress drives the sequence. */
  target: RefObject<HTMLElement | null>;
  className?: string;
};

export function CloudSequence({ target, className }: CloudSequenceProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const images = useRef<HTMLImageElement[]>([]);
  const current = useRef(0);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target, offset: ["start start", "end start"] });

  const draw = (index: number) => {
    const canvas = canvasRef.current;
    const img = images.current[index];
    if (!canvas || !img || !img.complete || img.naturalWidth === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { width, height } = canvas;
    const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight);
    const w = img.naturalWidth * scale;
    const h = img.naturalHeight * scale;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, (width - w) / 2, (height - h) / 2, w, h);
  };

  // Size the canvas to its box (capped DPR) and redraw on resize.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
      draw(current.current);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Preload frames: the first one eagerly, the rest after it.
  useEffect(() => {
    const count = reduce ? 1 : FRAME_COUNT;
    const loaded: HTMLImageElement[] = [];
    for (let i = 0; i < count; i++) {
      const img = new Image();
      img.decoding = "async";
      img.src = frameSrc(i);
      img.onload = () => {
        if (i === current.current) draw(i);
      };
      loaded.push(img);
    }
    images.current = loaded;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduce]);

  useMotionValueEvent(scrollYProgress as MotionValue<number>, "change", (p) => {
    if (reduce) return;
    const index = Math.min(FRAME_COUNT - 1, Math.max(0, Math.round(p * (FRAME_COUNT - 1))));
    if (index !== current.current) {
      current.current = index;
      draw(index);
    }
  });

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
