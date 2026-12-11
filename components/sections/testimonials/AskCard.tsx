/**
 * Testimonial Card (Framer component GnazsDOn2), used here for a paraphrased,
 * dated published ask. Outer 1.5px frame with corner brackets and 10px padding;
 * inner 24px surface. The raised variant is the white card with shadows.
 */
import { CornerBrackets } from "@/components/ui/Card";
import type { Ask } from "./data";
import styles from "./Testimonials.module.css";

function QuoteMark() {
  return (
    <svg width="19" height="19" viewBox="0 0 19 19" fill="none" aria-hidden="true" className={styles.quoteMark}>
      <path
        d="M 19 0.165 L 18.598 3.439 C 17.406 3.349 16.541 3.589 16.005 4.157 C 15.468 4.725 15.14 5.487 15.021 6.444 C 14.9 7.47 14.87 8.506 14.931 9.538 L 19 9.538 L 19 19 L 11.355 19 L 11.355 7.744 C 11.355 4.994 12.055 2.931 13.456 1.556 C 14.829 0.18 16.677 -0.283 19 0.166 Z M 7.645 0.165 L 7.242 3.44 C 6.05 3.35 5.186 3.59 4.649 4.158 C 4.113 4.726 3.785 5.488 3.666 6.445 C 3.546 7.401 3.516 8.433 3.576 9.539 L 7.645 9.539 L 7.645 19 L 0 19 L 0 7.744 C 0 4.994 0.7 2.931 2.101 1.556 C 3.472 0.18 5.32 -0.283 7.645 0.166 Z"
        fill="currentColor"
      />
    </svg>
  );
}

function Star() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="M 3.757 0.123 L 6.214 1.773 C 6.411 1.906 6.662 1.931 6.882 1.841 L 9.613 0.72 C 10.167 0.492 10.738 1.009 10.579 1.594 L 9.794 4.48 C 9.731 4.712 9.784 4.96 9.937 5.146 L 11.83 7.438 C 12.214 7.904 11.907 8.615 11.31 8.642 L 8.367 8.775 C 8.129 8.786 7.911 8.915 7.787 9.119 L 6.227 11.657 C 6.083 11.893 5.817 12.025 5.542 11.997 C 5.267 11.968 5.033 11.785 4.94 11.525 L 3.906 8.723 C 3.824 8.499 3.636 8.329 3.405 8.27 L 0.547 7.545 C -0.033 7.398 -0.195 6.639 0.272 6.26 L 2.576 4.396 C 2.762 4.244 2.863 4.011 2.846 3.771 L 2.64 0.786 C 2.598 0.18 3.258 -0.212 3.757 0.123 Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function AskCard({ ask }: { ask: Ask }) {
  return (
    <figure className={styles.frame}>
      <CornerBrackets />
      <div className={[styles.surface, ask.raised ? styles.raised : ""].filter(Boolean).join(" ")}>
        <div className={styles.top}>
          <div className={styles.meta}>
            <QuoteMark />
            <span className={styles.dateRow}>
              <time className={styles.date} dateTime={ask.isoDate}>
                {ask.date}
              </time>
              <Star />
            </span>
          </div>
          <blockquote className={`t-body-15 ${styles.text}`}>
            {ask.tabletText ? (
              <>
                <span className={styles.fullText}>{ask.text}</span>
                <span className={styles.tabletText}>{ask.tabletText}</span>
              </>
            ) : (
              ask.text
            )}
          </blockquote>
        </div>
        <figcaption className={styles.author}>
          <span className={styles.avatar} aria-hidden="true">
            {/* Plain <img>: a tiny static SVG mark. The organisation is named beside it. */}
            <img src={ask.logo.src} alt="" width={ask.logo.width} height={ask.logo.height} draggable={false} />
          </span>
          <span className={styles.who}>
            <span className="t-body-14">{ask.org}</span>
            <span className="t-body-12">{ask.source}</span>
          </span>
        </figcaption>
      </div>
    </figure>
  );
}
