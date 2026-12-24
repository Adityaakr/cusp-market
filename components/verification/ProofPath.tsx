/**
 * From one receipt to the root on Solana, with the real hashes. Left, the climb: the receipt's hash is joined with a
 * neighbour at each step until one root is left. Right, that root beside the one Solana holds, character by character;
 * any that differ are marked. Part of the receipt panel (components/developers/ReceiptLab.tsx).
 */
import type { AnchorProof } from "@/lib/cusp/api-types";
import { explorerUrl } from "@/lib/cusp/config";
import { hexShort } from "@/lib/cusp/format";
import { receiptsAnchorAccount } from "@cusp/sdk/provider-tx";
import { hourOf } from "./hour";
import styles from "./ProofPath.module.css";

/** 64 hex characters as eight groups of eight, those that differ from `other` marked. */
function Root({ hex, other }: { hex: string; other?: string | null }) {
  return (
    <code className={styles.root}>
      {Array.from({ length: 8 }, (_, g) => (
        <span key={g}>
          {[...hex.slice(g * 8, g * 8 + 8)].map((c, i) => (other && other[g * 8 + i] !== c ? <mark key={i}>{c}</mark> : c))}
        </span>
      ))}
    </code>
  );
}

export function ProofPath({ anchor, steps, solana, failed, onRetry }: { anchor: AnchorProof | null; steps: string[] | null; solana: string | null | undefined; failed: boolean; onRetry: () => void }) {
  if (!anchor || !steps) {
    return (
      <div className={styles.waiting}>
        <p>This receipt is waiting for its hour to close. Its root is posted to Solana about ten minutes after that; check again then.</p>
      </div>
    );
  }
  const root = steps[steps.length - 1]!;
  const same = solana === undefined ? null : solana === root;
  return (
    <div className={styles.path}>
      <div className={styles.climb}>
        <h3>From this receipt to the hour’s root</h3>
        <ol>
          <li>
            <span>This receipt</span>
            <code>{hexShort(steps[0]!, 6)}</code>
          </li>
          {anchor.proof.map((sibling, i) => (
            <li key={sibling}>
              <span>
                joined with <code>{hexShort(sibling, 4)}</code>
              </span>
              <code>{hexShort(steps[i + 1]!, 6)}</code>
            </li>
          ))}
        </ol>
      </div>
      <div className={styles.compare}>
        <div>
          <h3>Root your browser worked out</h3>
          <Root hex={root} other={solana} />
        </div>
        <div>
          <h3>Root held on Solana</h3>
          {solana ? <Root hex={solana} other={root} /> : <p className={styles.none}>{failed ? "Solana did not answer." : solana === null ? "Nothing is posted for this hour." : "Reading the account…"}</p>}
        </div>
        <p className={styles.verdict} data-same={same ?? undefined} role="status">
          {failed ? (
            <button type="button" onClick={onRetry}>
              Read it again
            </button>
          ) : same === null ? (
            "Comparing"
          ) : same ? (
            "Identical, all 64 characters"
          ) : (
            "Different: this is not the receipt that was anchored"
          )}
        </p>
        <p className={styles.where}>
          Receipts of {hourOf(anchor.epoch)}.{" "}
          <a href={explorerUrl("address", receiptsAnchorAccount(anchor.epoch))} target="_blank" rel="noreferrer">
            Open the account on Solana Explorer
          </a>
        </p>
      </div>
    </div>
  );
}
