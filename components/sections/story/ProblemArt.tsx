/**
 * Problem-card illustrations: one short pre-rendered loop per card with one caption under it. The loops are rendered
 * in Blender Cycles in the "Ink and sun" direction: black anodised aluminium and thermal paper in raking late sun,
 * laid on the card's own surface colour, so there is no plate behind them.
 *   closed gateway  a sealed box prints the answer's receipt and the MODEL line comes out blacked out
 *   open network    the lid lifts off a node engraved gemma-4-26b: its big socket holds a far smaller part
 *   cusp receipt    a receipt that names the model slides in and is stamped with the node's seal
 * Frame 0 of each loop is its key frame and doubles as the poster, so the still shown before playback, off screen
 * and under reduced motion is the story's moment, and playback starts from it without a jump. ProblemLoop plays a
 * loop only while it is on screen.
 */
import { ProblemLoop } from "./ProblemLoop";
import styles from "./ProblemArt.module.css";

type Kind = "blackbox" | "swap" | "receipt";

// fit: "contain" where the card is much wider than the loop (the raised CUSP card on desktop): the loop's edges fade
// into the surface colour, so the side margins it leaves are invisible and nothing of the receipt is cropped.
const ART: Record<Kind, { name: string; caption: string; position: string; fit: "cover" | "contain" }> = {
  blackbox: { name: "closed-gateway", caption: "Model hidden", position: "50% 40%", fit: "cover" },
  swap: { name: "open-network", caption: "Same label, smaller part", position: "50% 40%", fit: "cover" },
  receipt: { name: "cusp-receipt", caption: "Signed receipt", position: "50% 50%", fit: "contain" },
};

export function ProblemArt({ kind }: { kind: Kind }) {
  const art = ART[kind];
  const base = `/media/problem/${art.name}`;
  return (
    <figure className={styles.figure}>
      <div className={styles.frame}>
        <ProblemLoop
          className={styles.video}
          poster={`${base}.webp`}
          position={art.position}
          fit={art.fit}
          sources={[
            { src: `${base}.av1.mp4`, type: 'video/mp4; codecs="av01.0.04M.08"' },
            { src: `${base}.h264.mp4`, type: 'video/mp4; codecs="avc1.64001F"' },
          ]}
        />
      </div>
      <figcaption className={styles.caption}>{art.caption}</figcaption>
    </figure>
  );
}
