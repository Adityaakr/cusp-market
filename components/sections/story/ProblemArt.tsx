/**
 * Small illustrations for the problem cards. Blackbox: a request goes into a sealed gateway and an answer comes out
 * labelled "model: ?". Swap: a row of anonymous nodes where one quietly serves a smaller Q2 build in place of the 26B
 * model, flagged with a question mark. Receipt: the cusp object a CUSP answer carries, with its real field names and a
 * signature check. The motion is slow and decorative; it stops under reduced motion.
 */
import styles from "./ProblemArt.module.css";

export type ProblemArtKind = "blackbox" | "swap" | "receipt";

export function ProblemArt({ kind }: { kind: ProblemArtKind }) {
  if (kind === "blackbox")
    return (
      <div className={`${styles.art} ${styles.blackbox}`} aria-hidden="true">
        <span className={styles.pill}>request</span>
        <span className={styles.wire}>
          <i className={styles.packet} />
        </span>
        <span className={styles.box}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <rect x="3" y="7" width="10" height="7" stroke="currentColor" strokeWidth="1.4" />
            <path d="M5.5 7V5a2.5 2.5 0 015 0v2" stroke="currentColor" strokeWidth="1.4" />
          </svg>
          gateway
        </span>
        <span className={styles.wire}>
          <i className={`${styles.packet} ${styles.late}`} />
        </span>
        <span className={`${styles.pill} ${styles.answer}`}>
          answer
          <small>model: ?</small>
        </span>
      </div>
    );

  if (kind === "swap")
    return (
      <div className={`${styles.art} ${styles.swap}`} aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={`${styles.node} ${i === 2 ? styles.swapped : ""}`}>
            <span className={styles.nodeName}>node</span>
            <span className={styles.chip}>
              <span className={styles.chipBig}>26B</span>
              {i === 2 ? <span className={styles.chipSmall}>Q2</span> : null}
            </span>
            {i === 2 ? <span className={styles.badge}>?</span> : null}
          </span>
        ))}
      </div>
    );

  return (
    <div className={`${styles.art} ${styles.receiptArt}`} aria-hidden="true">
      <div className={styles.slip}>
        {[
          ["model", "gemma-4-26b"],
          ["provider", "EpZk…FSwJ"],
          ["tier", "signed"],
          ["costMicro", "39"],
          ["signature", "5e2a…c09b"],
        ].map(([k, v]) => (
          <span key={k} className={styles.row}>
            <span className={styles.k}>{k}</span>
            <span className={styles.v}>{v}</span>
          </span>
        ))}
        <span className={styles.ok}>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
            <path d="M3 8.5l3 3 7-7" stroke="currentColor" strokeWidth="2" />
          </svg>
          Verified, signed tier
        </span>
      </div>
    </div>
  );
}
