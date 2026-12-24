"use client";

import { useEffect, useRef } from "react";

/**
 * A muted looping video that plays only while at least a quarter of it is on screen. It never autoplays and
 * preloads nothing, so it costs no bytes until it is in view. Under reduced motion it never plays and rests on frame
 * 0, the key frame, which is also the poster.
 */
export function ProblemLoop({
  className,
  poster,
  position,
  fit,
  sources,
}: {
  className: string;
  poster: string;
  position: string;
  fit: "cover" | "contain";
  sources: readonly { src: string; type: string }[];
}) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let inView = false;
    const sync = () => {
      if (inView && !reduce.matches) {
        video.play().catch(() => {});
        return;
      }
      video.pause();
      if (reduce.matches && video.currentTime > 0) video.currentTime = 0;
    };
    const io =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            ([entry]) => {
              inView = entry.isIntersecting;
              sync();
            },
            { threshold: 0.25 },
          );
    io?.observe(video);
    reduce.addEventListener("change", sync);
    return () => {
      io?.disconnect();
      reduce.removeEventListener("change", sync);
    };
  }, []);

  return (
    <video
      ref={ref}
      className={className}
      style={{ objectPosition: position, objectFit: fit }}
      poster={poster}
      muted
      loop
      playsInline
      preload="none"
      disablePictureInPicture
      aria-hidden="true"
      tabIndex={-1}
    >
      {sources.map((source) => (
        <source key={source.src} src={source.src} type={source.type} />
      ))}
    </video>
  );
}
