/**
 * CUSP logo: the owner's sharp "C" mark (traced from the supplied artwork; files in public/brand) beside the
 * "CUSP" wordmark in the display face (Archivo, extended, 800). The mark is dark green on light surfaces and white on dark or brand surfaces.
 */

/** Brand green of the C mark and the app icon square. */
export const brandGreen = "#002816";

const MARK_PATH =
  "M0.2 127.5L2.1 121.5L3.7 118.5L5.0 114.5L6.7 111.5L10.1 103.5L11.9 100.5L13.5 96.5L22.2 80.5L35.2 60.5L43.7 49.5L52.5 39.6L58.7 33.5L70.5 23.3L82.5 15.3L92.5 10.2L102.5 6.1L112.5 3.1L119.5 2.0L122.5 1.1L127.5 0.8L129.5 0.3L209.5 0.3L210.0 1.5L209.6 2.5L205.2 10.5L195.0 31.5L194.0 32.5L193.9 33.5L191.1 38.5L189.8 41.5L180.5 59.2L179.5 59.4L132.5 59.4L129.5 59.9L119.5 60.1L99.5 63.2L88.5 66.2L74.5 71.0L61.5 77.0L50.5 83.2L41.5 89.3L33.5 95.6L32.5 96.1L21.7 105.5L7.5 119.7L2.1 125.5L0.8 127.5L1.0 128.5L7.4 135.5L21.5 149.6L28.5 155.8L38.5 163.8L45.5 168.9L60.5 178.0L70.5 182.8L77.5 185.7L86.5 188.9L96.5 191.7L112.5 194.9L121.5 195.3L122.5 195.8L130.5 196.0L179.5 196.0L180.5 196.4L210.2 254.5L209.5 255.1L207.5 255.1L126.5 254.8L118.5 253.7L106.5 250.7L105.5 250.1L98.5 248.0L97.5 247.2L93.5 245.8L82.5 240.0L77.5 236.9L69.5 231.1L56.5 219.8L47.1 209.5L38.1 198.5L27.0 182.5L16.0 163.5L7.2 145.5L5.8 141.5L5.1 140.5L2.1 133.5L0.2 128.5Z";

export function LogoMark({
  size = 27,
  className,
  tone = "green",
}: {
  size?: number;
  className?: string;
  tone?: "green" | "white" | "current";
}) {
  const fill = tone === "green" ? brandGreen : tone === "white" ? "#fff" : "currentColor";
  return (
    <svg
      width={Math.round((size * 211) / 256)}
      height={size}
      viewBox="0 0 211 256"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path d={MARK_PATH} fill={fill} />
    </svg>
  );
}

export function Wordmark({ size = 16, tone = "ink" }: { size?: number; tone?: "ink" | "white" | "current" }) {
  return (
    <span
      style={{
        fontFamily: "var(--cusp-font-display)",
        fontStretch: "var(--cusp-mark-stretch)",
        fontWeight: 800,
        fontSize: size,
        letterSpacing: "-0.01em",
        textTransform: "uppercase",
        lineHeight: 1,
        color: tone === "ink" ? "var(--cusp-ink)" : tone === "white" ? "#fff" : "currentColor",
      }}
    >
      CUSP
    </span>
  );
}
