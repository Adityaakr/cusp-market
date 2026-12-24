/**
 * Illustrations for the problem cards, drawn as one schematic language: a drafting-grid stage, white tiles with
 * ring-and-shadow elevation, hairline connectors, mono labels and CUSP red as the only accent.
 * - blackbox: a request (red signal) runs into a sealed gateway and leaves grey: the response's model and node are
 *   redacted.
 * - swap: three nodes all claim gemma-4-26b; one quietly shrinks its weights from bf16 to a Q2 build while its claim
 *   stays the same.
 * - receipt: the cusp object a response carries; the node's signature is written, then checked.
 * Each loops one lead motion slowly; under reduced motion each shows its final frame, still.
 */
import styles from "./ProblemArt.module.css";

export type ProblemArtKind = "blackbox" | "swap" | "receipt";

function Redacted({ w }: { w: number }) {
  return <span className={styles.redacted} style={{ ["--w" as string]: `${w}px` }} />;
}

export function ProblemArt({ kind }: { kind: ProblemArtKind }) {
  if (kind === "blackbox")
    return (
      <div className={styles.stage} aria-hidden="true">
        <div className={styles.flow}>
          <div className={styles.tile}>
            <span className={styles.label}>request</span>
            <span className={styles.value}>gemma-4-26b</span>
          </div>
          <span className={styles.line}>
            <i className={`${styles.signal} ${styles.signalIn}`} />
          </span>
          <div className={styles.vault}>
            <span className={styles.plate} />
            <span className={styles.plate} />
            <div className={styles.vaultFace}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <rect x="3" y="7" width="10" height="7" rx="1" stroke="currentColor" strokeWidth="1.3" />
                <path d="M5.5 7V5a2.5 2.5 0 015 0v2" stroke="currentColor" strokeWidth="1.3" />
              </svg>
              <span>gateway</span>
            </div>
          </div>
          <span className={styles.line}>
            <i className={`${styles.signal} ${styles.signalOut}`} />
          </span>
          <div className={`${styles.tile} ${styles.response}`}>
            <span className={styles.label}>response</span>
            <span className={styles.kv}>
              model <Redacted w={30} />
            </span>
            <span className={styles.kv}>
              node <Redacted w={24} />
            </span>
          </div>
        </div>
      </div>
    );

  if (kind === "swap")
    return (
      <div className={styles.stage} aria-hidden="true">
        <div className={`${styles.tile} ${styles.rack}`}>
          <span className={`${styles.rackRow} ${styles.rackHead}`}>
            <span>node</span>
            <span>claims</span>
            <span>weights</span>
            <span />
          </span>
          {["n-01", "n-02", "n-03"].map((n, i) => (
            <span key={n} className={`${styles.rackRow} ${i === 1 ? styles.swapped : ""}`}>
              <span className={styles.muted}>{n}</span>
              <span>gemma-4-26b</span>
              <span className={styles.meter}>
                <i />
              </span>
              <span className={styles.quant}>
                <span className={styles.quantRoll}>
                  <span>bf16</span>
                  {i === 1 ? <span className={styles.red}>Q2</span> : null}
                </span>
              </span>
            </span>
          ))}
        </div>
      </div>
    );

  return (
    <div className={styles.stage} aria-hidden="true">
      <div className={styles.slipStack}>
        <span className={styles.slipGhost} />
        <div className={`${styles.tile} ${styles.slip}`}>
          {[
            ["model", "gemma-4-26b"],
            ["provider", "EpZk…FSwJ"],
            ["tier", "signed"],
            ["costMicro", "39"],
          ].map(([k, v]) => (
            <span key={k} className={styles.kv}>
              <span className={styles.muted}>{k}</span>
              <span>{v}</span>
            </span>
          ))}
          <span className={styles.kv}>
            <span className={styles.muted}>signature</span>
            <span className={styles.sig}>5e2a…c09b</span>
          </span>
          <span className={styles.check}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
              <path d="M3 8.5l3 3 7-7" stroke="currentColor" strokeWidth="2" pathLength="1" />
            </svg>
            <span>signature valid, tier signed</span>
          </span>
        </div>
      </div>
    </div>
  );
}
