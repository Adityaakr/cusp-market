"use client";

/**
 * A signed receipt, checked in this browser: the checks (lib/cusp/receipt.ts), what the tier proves and does not,
 * and every field with a one-line explanation (lib/cusp/receipt-fields.ts).
 */
import Link from "next/link";
import { useMemo, useState } from "react";
import type {
  AnchorProof,
  Countersignature,
  SignedReceiptV1,
} from "@/lib/cusp/api-types";
import { addr, hexShort, microUsdc } from "@/lib/cusp/format";
import { checkReceipt, type ReceiptCheckInput } from "@/lib/cusp/receipt";
import { receiptRows } from "@/lib/cusp/receipt-fields";
import { tierHref, tierInfo } from "@/lib/cusp/tiers";
import { useCopy } from "../api";
import { CheckList, KV, Panel, TierTag, cx, ui } from "../ui";
import styles from "./Receipt.module.css";

export function ReceiptCard({
  receipt,
  countersignature,
  tier,
  costMicro,
  request,
  response,
  expect,
  anchor,
  title = "Receipt",
  sample,
  compact,
}: {
  receipt: SignedReceiptV1;
  countersignature?: Countersignature | null;
  tier?: string | null;
  costMicro?: string | null;
  request?: ReceiptCheckInput["request"];
  response?: ReceiptCheckInput["response"];
  expect?: ReceiptCheckInput["expect"];
  anchor?: AnchorProof | null;
  title?: string;
  sample?: boolean;
  /** A preview: the verdict and the key fields only; the checks and the field guide are on the receipt's page. */
  compact?: boolean;
}) {
  const result = useMemo(
    () =>
      checkReceipt({
        receipt,
        countersignature,
        request,
        response,
        expect,
        anchor,
      }),
    [receipt, countersignature, request, response, expect, anchor],
  );
  const [fields, setFields] = useState(false);
  const copy = useCopy();
  const r = receipt.receipt;
  const t = tierInfo(tier);
  const failed = result.checks.filter((c) => c.ok === false).length;

  return (
    <Panel
      title={title}
      subtitle={
        sample
          ? "Sample receipt, signed with a fixed sample key. Checked in this browser all the same."
          : "Checked in this browser. Nothing here asks the gateway to vouch for itself."
      }
      actions={tier ? <TierTag tier={tier} /> : undefined}
    >
      <div
        className={cx(
          styles.verdict,
          failed ? styles.verdictBad : styles.verdictOk,
        )}
        role="status"
      >
        <span className={styles.verdictMark} aria-hidden="true">
          {failed ? "✕" : "✓"}
        </span>
        <span>
          {failed
            ? `${failed} check${failed === 1 ? "" : "s"} failed. Do not rely on this answer's receipt.`
            : `Every check that could run passed (${result.checks.filter((c) => c.ok).length} of ${result.checks.length}).`}
        </span>
      </div>

      <KV
        rows={
          compact
            ? [
                ["Model", r.model],
                [
                  "Provider",
                  <Link
                    key="p"
                    href={`/app/providers/${r.provider}`}
                    className={ui.linkish}
                  >
                    {addr(r.provider, 6)}
                  </Link>,
                ],
                ["Tokens", `${r.promptTokens} in · ${r.completionTokens} out`],
                ...(costMicro != null
                  ? ([["Billed", microUsdc(costMicro)]] as [string, string][])
                  : []),
                ["Receipt hash", hexShort(result.receiptHash, 10)],
              ]
            : [
                ["Model", r.model],
                [
                  "Provider",
                  <Link
                    key="p"
                    href={`/app/providers/${r.provider}`}
                    className={ui.linkish}
                  >
                    {addr(r.provider, 6)}
                  </Link>,
                ],
                ["Manifest", hexShort(r.manifestRoot, 10)],
                [
                  "Engine",
                  `${r.engine}${r.engineVersion ? ` ${r.engineVersion}` : ""}${r.gpuClass ? ` · ${r.gpuClass}` : ""}`,
                ],
                [
                  "Tokens",
                  `${r.promptTokens} in · ${r.completionTokens} out${r.reasoningTokens ? ` · ${r.reasoningTokens} reasoning` : ""}`,
                ],
                ...(costMicro != null
                  ? ([["Billed", microUsdc(costMicro)]] as [string, string][])
                  : []),
                ["Receipt hash", hexShort(result.receiptHash, 10)],
              ]
        }
      />

      {compact ? null : (
        <>
          <div className={styles.block}>
            <p className={styles.blockTitle}>Checks</p>
            <CheckList
              rows={result.checks.map((c) => ({
                key: c.key,
                label: c.label,
                ok: c.ok,
                detail: c.detail,
              }))}
            />
          </div>

          {tier ? (
            <div className={styles.tierNote}>
              <p>
                <b>{t.label}</b> proves: {t.proves}
              </p>
              <p>
                It does not prove: {t.doesNotProve}{" "}
                <Link href={tierHref(t.tier)} className={ui.linkish}>
                  All tiers
                </Link>
              </p>
            </div>
          ) : null}

          <div className={styles.block}>
            <button
              type="button"
              className={styles.toggle}
              aria-expanded={fields}
              onClick={() => setFields((v) => !v)}
            >
              {fields ? "Hide" : "Show"} every field, explained
            </button>
            {fields ? (
              <dl className={styles.fields}>
                {receiptRows(r).map((row) => (
                  <div key={row.key} className={styles.field}>
                    <dt className={styles.fieldKey}>{row.key}</dt>
                    <dd className={styles.fieldValue}>{row.value}</dd>
                    <dd className={styles.fieldHelp}>{row.help}</dd>
                  </div>
                ))}
                <div className={styles.field}>
                  <dt className={styles.fieldKey}>signature</dt>
                  <dd className={styles.fieldValue}>{receipt.signature}</dd>
                  <dd className={styles.fieldHelp}>
                    Ed25519 by the receipt key over
                    &ldquo;cusp.receipt.v1&rdquo; and the canonical JSON of the
                    fields above.
                  </dd>
                </div>
              </dl>
            ) : null}
            <button
              type="button"
              className={styles.toggle}
              onClick={() =>
                copy(
                  JSON.stringify({ receipt, countersignature }, null, 2),
                  "Receipt JSON copied",
                )
              }
            >
              Copy receipt JSON
            </button>
          </div>
        </>
      )}
    </Panel>
  );
}
