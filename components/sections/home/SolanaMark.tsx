/**
 * The official Solana logomark (solana.com/branding, public/logos/solana-logomark.svg), inline so its three bars can
 * move: the same path data split per bar, and the same gradient. Each bar is drawn exactly as the official mark; over it,
 * clipped to the bar, lies a layer of the same colours that flows through it (the official gradient mirrored so it loops
 * without a seam). Motion is CSS only (Hero.module.css); with reduced motion the flow layer is hidden and the mark is the
 * official mark exactly.
 *
 * Over the mark runs lightning: a bright pulse races along each bar's edge, and jagged bolts crackle between and
 * across the bars, each on its own timing so the strikes never fall into an obvious beat. All of it is hidden with
 * reduced motion.
 */
import styles from "./Hero.module.css";

/** Top, middle, bottom. */
const bars = [
  "M1.93563 21.7905H80.9743C81.5055 21.7907 82.0312 21.6845 82.5185 21.4783C83.0058 21.2721 83.4444 20.9704 83.8068 20.592L100.48 3.17219C100.737 2.90357 100.908 2.56758 100.972 2.2055C101.036 1.84342 100.99 1.47103 100.84 1.13408C100.689 0.79713 100.441 0.510296 100.126 0.308823C99.8104 0.107349 99.4415 1.24074e-05 99.0644 0L20.0301 0C19.5002 0.000878397 18.9762 0.107699 18.4904 0.313848C18.0047 0.519998 17.5676 0.821087 17.2061 1.19848L0.524723 18.6183C0.267681 18.8866 0.0966198 19.2223 0.0325185 19.5839C-0.0315829 19.9456 0.0140624 20.3177 0.163856 20.6545C0.31365 20.9913 0.561081 21.2781 0.875804 21.4799C1.19053 21.6817 1.55886 21.7896 1.93563 21.7905Z",
  "M83.8068 34.3032C83.4444 33.9248 83.0058 33.6231 82.5185 33.4169C82.0312 33.2108 81.5055 33.1045 80.9743 33.1048H1.93563C1.55849 33.1048 1.18957 33.2121 0.874202 33.4136C0.558829 33.6151 0.31074 33.9019 0.160416 34.2388C0.0100923 34.5758 -0.0359181 34.9482 0.0280382 35.3103C0.0919944 35.6723 0.263131 36.0083 0.520422 36.277L17.2061 53.6968C17.5676 54.0742 18.0047 54.3752 18.4904 54.5814C18.9762 54.7875 19.5002 54.8944 20.0301 54.8952H99.0644C99.4415 54.8952 99.8104 54.7879 100.126 54.5864C100.441 54.3849 100.689 54.0981 100.84 53.7612C100.99 53.4242 101.036 53.0518 100.972 52.6897C100.908 52.3277 100.737 51.9917 100.48 51.723L83.8068 34.3032Z",
  "M100.48 69.3817L83.8068 86.8015C83.4444 87.1799 83.0058 87.4816 82.5185 87.6878C82.0312 87.894 81.5055 88.0003 80.9743 88H1.93563C1.55849 88 1.18957 87.8926 0.874202 87.6912C0.558829 87.4897 0.31074 87.2029 0.160416 86.8659C0.0100923 86.529 -0.0359181 86.1566 0.0280382 85.7945C0.0919944 85.4324 0.263131 85.0964 0.520422 84.8278L17.2061 67.408C17.5676 67.0306 18.0047 66.7295 18.4904 66.5234C18.9762 66.3172 19.5002 66.2104 20.0301 66.2095H99.0644C99.4415 66.2095 99.8104 66.3169 100.126 66.5183C100.441 66.7198 100.689 67.0067 100.84 67.3436C100.99 67.6806 101.036 68.0529 100.972 68.415C100.908 68.7771 100.737 69.1131 100.48 69.3817Z",
];

/** Bolts, in the mark's own units: between the bars (the gaps sit at y 22-33 and 55-66), down across all three, and
 *  short sparks off the bars' tips. Each is drawn twice, a coloured glow under a white core. */
const bolts = [
  "M12 27.5 L21 24.6 L28 29.8 L37 25.2 L45 30.4 L54 24.8 L62 29.6 L71 25.4 L79 29.2 L90 26.4",
  "M10 60.8 L19 63.6 L27 57.9 L36 62.9 L44 57.5 L53 63.2 L61 58.3 L70 62.4 L79 57.7 L91 60.6",
  "M60 -7 L55 7 L62 15 L52 30 L61 41 L50 55 L58 66 L48 80 L55 95",
  "M31 -5 L36 9 L28 22 L37 34 L27 47 L35 60 L26 73 L33 93",
  "M99 3 L106 -2 L104 6 L113 3",
  "M2 37 L-6 33 L-3 41 L-11 40",
  "M99 69 L107 73 L102 77 L110 82",
];

export function SolanaMark() {
  return (
    <svg className={styles.solanaMark} width="101" height="88" viewBox="0 0 101 88" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="solana-mark" x1="8.52558" y1="90.0973" x2="88.9933" y2="-3.01622" gradientUnits="userSpaceOnUse">
          <stop offset="0.08" stopColor="#9945FF" />
          <stop offset="0.3" stopColor="#8752F3" />
          <stop offset="0.5" stopColor="#5497D5" />
          <stop offset="0.6" stopColor="#43B4CA" />
          <stop offset="0.72" stopColor="#28E0B9" />
          <stop offset="0.97" stopColor="#19FB9B" />
        </linearGradient>
        {/* The official stops along the official vector, mirrored beyond it: moving the layer by twice the vector
            (161, -186.2) brings it back to where it began. */}
        <linearGradient
          id="solana-flow"
          x1="8.52558"
          y1="90.0973"
          x2="88.9933"
          y2="-3.01622"
          gradientUnits="userSpaceOnUse"
          spreadMethod="reflect"
        >
          <stop offset="0.08" stopColor="#9945FF" />
          <stop offset="0.3" stopColor="#8752F3" />
          <stop offset="0.5" stopColor="#5497D5" />
          <stop offset="0.6" stopColor="#43B4CA" />
          <stop offset="0.72" stopColor="#28E0B9" />
          <stop offset="0.97" stopColor="#19FB9B" />
        </linearGradient>
        {bars.map((d, i) => (
          <clipPath key={d} id={`solana-bar-${i}`}>
            <path d={d} />
          </clipPath>
        ))}
      </defs>
      {bars.map((d, i) => (
        <g key={d} className={styles.solanaFan}>
          <g className={styles.solanaBar}>
            <path d={d} fill="url(#solana-mark)" />
            <g className={styles.solanaFlowLayer} clipPath={`url(#solana-bar-${i})`}>
              <g className={styles.solanaFlowBoost}>
                {/* Wide and tall enough to cover the bar at every offset of both flows. */}
                <rect className={styles.solanaFlow} x="-330" y="-10" width="440" height="480" fill="url(#solana-flow)" />
              </g>
            </g>
            {/* Clipped to the bar, so the pulse is a bright line just inside its edge. */}
            <path className={styles.solanaEdge} d={d} pathLength={100} clipPath={`url(#solana-bar-${i})`} />
          </g>
        </g>
      ))}
      <g className={styles.solanaBolts}>
        {bolts.map((d) => (
          <g key={d} className={styles.solanaBolt}>
            <path className={styles.solanaBoltGlow} d={d} pathLength={100} />
            <path className={styles.solanaBoltCore} d={d} pathLength={100} />
          </g>
        ))}
      </g>
    </svg>
  );
}
