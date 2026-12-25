"use client";

/**
 * Model developers' vaults, from the gateway's `GET /v1/dev/vaults`: what each model's vault on Solana holds and has
 * been paid, read from the chain, and the latest daily fundings with their transactions. Nothing is invented: when
 * the gateway does not answer or does not publish vaults, the panel says so.
 */
import { useEffect, useState } from "react";
import { explorerUrl } from "@/lib/cusp/config";
import { microCredits } from "@/lib/cusp/format";
import { apiBase } from "@/lib/site";
import own from "./DevVaults.module.css";
import styles from "./LiveMarket.module.css";

type Vault = { model: string; manifest_root: string; claim: "unclaimed" | "pending" | "challenged" | "claimed"; vault: string; balance_micro: string; accrued_micro: string; last_funded_epoch: number; days_funded: number };
type Funding = { epoch: number; manifest_root: string; model: string | null; amount_micro: string; requests: number; signature: string };
type View = { dev_share_bps: number | null; vaults: Vault[]; fundings: Funding[]; chain: "read" | "unavailable" };
type State = { kind: "loading" } | { kind: "error" } | { kind: "missing" } | { kind: "ready"; view: View };

const CLAIM: Record<Vault["claim"], string> = { unclaimed: "Not claimed", pending: "Claim pending", challenged: "Claim challenged", claimed: "Claimed" };
const day = (epoch: number) => new Date(epoch * 86_400_000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const isSignature = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(s);

export function DevVaults() {
  const [state, setState] = useState<State>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    fetch(`${apiBase}/v1/dev/vaults`, { headers: { accept: "application/json" } })
      .then(async (r) => (r.status === 404 ? ({ kind: "missing" } as const) : r.ok ? ({ kind: "ready", view: (await r.json()) as View } as const) : ({ kind: "error" } as const)))
      .catch(() => ({ kind: "error" }) as const)
      .then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, []);

  const view = state.kind === "ready" ? state.view : null;
  // Vaults the daily funding has paid into; one funded by hand for a test is left out.
  const funded = view ? view.vaults.filter((v) => v.days_funded > 0 && BigInt(v.accrued_micro) > 0n) : [];
  const message =
    state.kind === "loading"
      ? "Reading the vaults…"
      : state.kind === "error"
        ? "The gateway did not answer. Reload to try again."
        : state.kind === "missing"
          ? "The gateway does not publish vault balances yet."
          : view!.chain === "unavailable"
            ? "The gateway cannot read the chain right now."
            : funded.length === 0
              ? "No model’s vault has been funded yet."
              : null;
  const names = new Map(funded.map((v) => [v.manifest_root, v.model]));

  return (
    <div className={styles.offers}>
      <div className={styles.scroll} tabIndex={0} role="region" aria-label="Model developer vaults">
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">Model</th>
              <th scope="col">In the vault</th>
              <th scope="col">Paid in, all time</th>
              <th scope="col">Last funded</th>
              <th scope="col">Developer</th>
            </tr>
          </thead>
          <tbody>
            {message ? (
              <tr>
                <td colSpan={5} className={styles.message}>
                  {message}
                </td>
              </tr>
            ) : (
              funded.map((v) => (
                <tr key={v.manifest_root}>
                  <th scope="row">{v.model}</th>
                  <td>
                    <a href={explorerUrl("address", v.vault)} target="_blank" rel="noreferrer">
                      {microCredits(v.balance_micro)}
                    </a>
                  </td>
                  <td>{microCredits(v.accrued_micro)}</td>
                  <td>{v.last_funded_epoch > 0 ? day(v.last_funded_epoch) : "–"}</td>
                  <td>{CLAIM[v.claim]}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {view && view.fundings.length > 0 ? (
        <div className={`${styles.scroll} ${own.history}`} tabIndex={0} role="region" aria-label="Latest vault fundings">
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">Model</th>
                <th scope="col">Paid in</th>
                <th scope="col">Requests</th>
                <th scope="col">Transaction</th>
              </tr>
            </thead>
            <tbody>
              {view.fundings.slice(0, 8).map((f) => (
                <tr key={`${f.epoch}-${f.manifest_root}`}>
                  <th scope="row">{day(f.epoch)}</th>
                  <td>{f.model ?? names.get(f.manifest_root) ?? `${f.manifest_root.slice(0, 10)}…`}</td>
                  <td>{microCredits(f.amount_micro)}</td>
                  <td>{f.requests.toLocaleString("en-US")}</td>
                  <td>
                    {isSignature(f.signature) ? (
                      <a href={explorerUrl("tx", f.signature)} target="_blank" rel="noreferrer">
                        {`${f.signature.slice(0, 8)}…`}
                      </a>
                    ) : (
                      "On chain"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <p className={styles.foot}>
        {view?.dev_share_bps != null ? `${view.dev_share_bps / 100}%` : "1%"} of each paid request, counted per model for each UTC day, read from the program on Solana when you opened this page. A model’s developer withdraws it once they claim the model.
      </p>
    </div>
  );
}
