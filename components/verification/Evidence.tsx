"use client";

/**
 * The evidence behind the claims on /verification, live: the latest hourly roots, and who can answer a request now
 * with the stake each has on Solana (read from Solana, not the gateway) and its latest test-prompt result. A provider
 * with no stake or no test says so; nothing is filled in for it.
 */
import Link from "next/link";
import { useEffect, useState } from "react";
import { receiptsAnchorAccount } from "@cusp/sdk/provider-tx";
import { explorerUrl } from "@/lib/cusp/config";
import { hexShort } from "@/lib/cusp/format";
import { readStakes } from "@/lib/cusp/onchain";
import { apiBase } from "@/lib/site";
import { hourOf } from "./hour";
import styles from "./Verification.module.css";

type Anchor = { kind: string; epoch: number; root: string; count: number; signature: string | null };
type Admission = { at: number; passed: boolean; checks: { name: string; ok: boolean; detail?: string }[] };
type Provider = { provider: string; name: string; operator: string; status: string; chain_status: string | null; connected: boolean };
type Backer = Provider & { stake: bigint | null | undefined; test: Admission | null | undefined };

const getJson = async <T,>(path: string, signal: AbortSignal): Promise<T> => {
  const r = await fetch(`${apiBase}${path}`, { signal });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return (await r.json()) as T;
};

/** undefined while loading, null when the gateway gave no answer. */
function useLoad<T>(load: (signal: AbortSignal) => Promise<T>): T | null | undefined {
  const [value, setValue] = useState<T | null>();
  useEffect(() => {
    const ctl = new AbortController();
    load(ctl.signal).then(
      (v) => !ctl.signal.aborted && setValue(v),
      () => !ctl.signal.aborted && setValue(null),
    );
    return () => ctl.abort();
  }, [load]);
  return value;
}

const loadAnchors = async (signal: AbortSignal) => (await getJson<{ data: Anchor[] }>("/v1/anchors", signal)).data.filter((a) => a.kind === "receipts" && a.signature).slice(0, 5);

async function loadBackers(signal: AbortSignal): Promise<Backer[]> {
  const { data } = await getJson<{ data: Provider[] }>("/v1/providers", signal);
  // Only providers that may take a request; the others are listed in the directory but get none.
  const serving = data.filter((p) => p.status === "active" || p.status === "probation").sort((a, b) => Number(b.connected) - Number(a.connected));
  const [stakes, tests] = await Promise.all([
    readStakes(serving.map((p) => p.provider), signal).catch(() => undefined),
    Promise.all(
      serving.map((p) =>
        getJson<{ reports: Admission[] }>(`/v1/node/admission?provider=${p.provider}`, signal).then(
          (r) => [...r.reports].sort((a, b) => b.at - a.at)[0] ?? null,
          () => undefined,
        ),
      ),
    ),
  ]);
  return serving.map((p, i) => ({ ...p, stake: stakes?.[i], test: tests[i] }));
}

function Message({ span, children }: { span: number; children: string }) {
  return (
    <tr>
      <td colSpan={span} className={styles.message}>
        {children}
      </td>
    </tr>
  );
}

export function LatestRoots() {
  const anchors = useLoad(loadAnchors);
  return (
    <figure className={styles.sheet}>
      <figcaption>Latest roots on Solana</figcaption>
      <table>
        <thead>
          <tr>
            <th scope="col">Hour</th>
            <th scope="col">Receipts</th>
            <th scope="col">Root</th>
          </tr>
        </thead>
        <tbody>
          {anchors === undefined ? (
            <Message span={3}>Reading the latest roots…</Message>
          ) : anchors === null ? (
            <Message span={3}>The gateway did not answer. Reload to try again.</Message>
          ) : (
            anchors.map((a) => (
              <tr key={a.epoch}>
                <th scope="row">{hourOf(a.epoch)}</th>
                <td>{a.count.toLocaleString("en-US")}</td>
                <td>
                  <a href={explorerUrl("address", receiptsAnchorAccount(a.epoch))} target="_blank" rel="noreferrer">
                    {hexShort(a.root, 6)}
                  </a>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      <p>An hour with no requests has no root.</p>
    </figure>
  );
}

/**
 * The standing on Solana, not the gateway's routing label (which says probation for a provider that has not passed
 * admission yet). CUSP's own nodes are not registered there and are said to be CUSP's.
 */
function standing(p: Provider): string {
  if (p.chain_status === "registered") return "Awaiting admission";
  if (p.chain_status === "probation") return "Probation";
  if (p.chain_status === "active") return "Active";
  return p.operator === "cusp" ? "CUSP’s own" : p.status === "probation" ? "Awaiting admission" : "Active";
}

function testResult(t: Backer["test"]): string {
  if (t === undefined) return "No answer";
  if (t === null) return "Not run yet";
  const prompts = /^(\d+)\/(\d+)/.exec(t.checks.find((c) => c.name === "canary band")?.detail ?? "");
  const failed = t.checks.filter((c) => !c.ok).length;
  const matched = prompts ? `${prompts[1]} of ${prompts[2]} matched` : t.passed ? "Passed" : "Did not pass";
  return failed ? `${matched}; ${failed} other ${failed === 1 ? "check" : "checks"} failed` : matched;
}

export function Backers() {
  const rows = useLoad(loadBackers);
  return (
    <figure className={styles.sheet}>
      <figcaption>Who can answer you, and what stands behind them</figcaption>
      <table>
        <thead>
          <tr>
            <th scope="col">Provider</th>
            <th scope="col">Run by</th>
            <th scope="col">Stake on Solana</th>
            <th scope="col">Test prompts</th>
            <th scope="col">Standing</th>
          </tr>
        </thead>
        <tbody>
          {rows === undefined ? (
            <Message span={5}>Reading providers and their stakes…</Message>
          ) : rows === null ? (
            <Message span={5}>The gateway did not answer. Reload to try again.</Message>
          ) : (
            rows.map((p) => (
              <tr key={p.provider}>
                <th scope="row">
                  <Link href={`/app/providers/${p.provider}`}>{p.name}</Link>
                  <span>{p.connected ? "online now" : "offline"}</span>
                </th>
                <td data-label="Run by">{p.operator === "cusp" ? "CUSP" : "Independent"}</td>
                <td data-label="Stake on Solana">{p.stake === undefined ? "No answer" : p.stake === null ? "None" : `${Number(p.stake) / 1e6} USDC`}</td>
                <td data-label="Test prompts">{testResult(p.test)}</td>
                <td data-label="Standing">{standing(p)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      <p>Your browser reads each stake from Solana. The rest comes from the CUSP gateway.</p>
    </figure>
  );
}
