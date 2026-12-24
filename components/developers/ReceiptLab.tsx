"use client";

/**
 * A real receipt, explained by checking it: the four places it passes through (your request, the node's signature,
 * CUSP's countersignature, the hourly root on Solana), then the receipt itself with the checks this browser runs on
 * it (lib/cusp/receipt.ts, the SDK's own code). The root and the signing key's registration are read from Solana
 * itself, not from the gateway (lib/cusp/onchain.ts). Changing a value shows which check breaks. With `proof`, the
 * steps from the receipt to the root are drawn too (the /verification page). Any request id can be pasted in. Hash checks of the text itself need the request and answer, which only the caller holds; it says so.
 */
import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { AnchorProof, Countersignature, SignedReceiptV1 } from "@/lib/cusp/api-types";
import { explorerUrl } from "@/lib/cusp/config";
import { receiptV1Hash } from "@cusp/sdk/receipt-v1";
import { addr, hexShort } from "@/lib/cusp/format";
import { foldProof, receiptLeaf } from "@/lib/cusp/merkle";
import { readEvidence, type OnchainEvidence } from "@/lib/cusp/onchain";
import { checkReceipt } from "@/lib/cusp/receipt";
import { apiBase } from "@/lib/site";
import { ProofPath } from "@/components/verification/ProofPath";
import styles from "./Developers.module.css";

/** From a provider whose signing key is registered on Solana, so every check below has something to pass. */
const EXAMPLE = "01MAK36WMDB4ARA4C9M0AMJNSF";

type Generation = { id: string; model: string; provider: string; tier: string | null; receipt: SignedReceiptV1 | null; countersignature: Countersignature | null; anchor: AnchorProof | null };
/** What the browser read beside the receipt: who the provider is (gateway) and what Solana holds. */
type Chain = { key: string; who?: { name: string; operator: string }; evidence?: OnchainEvidence; failed?: boolean };
type Edit = "none" | "model" | "tokens" | "bill";

const EDITS: { id: Edit; label: string }[] = [
  { id: "none", label: "As signed" },
  { id: "model", label: "Change the model" },
  { id: "tokens", label: "Add a token" },
  { id: "bill", label: "Raise the bill" },
];

/** One character of the first number in a model id: gpt-oss-20b becomes gpt-oss-70b. */
const otherModel = (m: string) => (/\d/.test(m) ? m.replace(/\d/, (d) => (d === "7" ? "2" : "7")) : `${m}x`);

export function ReceiptLab({ proof = false }: { proof?: boolean }) {
  const [id, setId] = useState(EXAMPLE);
  const [input, setInput] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [got, setGot] = useState<{ key: string; gen?: Generation; error?: string } | null>(null);
  const [edit, setEdit] = useState<Edit>("none");
  const [read, setRead] = useState<Chain | null>(null);
  const [rereads, setRereads] = useState(0);
  const key = `${id}:${attempt}`;

  useEffect(() => {
    const ctl = new AbortController();
    const done = (v: { gen?: Generation; error?: string }) => !ctl.signal.aborted && setGot({ key, ...v });
    fetch(`${apiBase}/v1/generation?id=${encodeURIComponent(id)}`, { signal: ctl.signal })
      .then(async (r) => {
        if (r.status === 404) return done({ error: "No request has this id. Ids look like 01MAMK4F… and come back as cusp.requestId." });
        if (!r.ok) throw new Error(String(r.status));
        const gen = (await r.json()) as Generation;
        done(gen.receipt ? { gen } : { error: "This request has no receipt: it failed before an answer, and was not charged." });
      })
      .catch(() => done({ error: "The gateway did not answer." }));
    return () => ctl.abort();
  }, [id, key]);

  const loading = got?.key !== key;
  const gen = loading ? undefined : got?.gen;
  const chainKey = `${key}:${rereads}`;
  const chain = read?.key === chainKey ? read : null;

  useEffect(() => {
    if (!gen?.receipt) return;
    const ctl = new AbortController();
    const who = fetch(`${apiBase}/v1/providers/${gen.provider}`, { signal: ctl.signal })
      .then((r) => (r.ok ? (r.json() as Promise<{ name: string; operator: string }>) : undefined))
      .catch(() => undefined);
    const evidence = readEvidence({ signer: gen.receipt.receipt.signer, epoch: gen.anchor?.epoch ?? null }, ctl.signal).catch(() => undefined);
    void Promise.all([who, evidence]).then(([w, e]) => !ctl.signal.aborted && setRead({ key: chainKey, who: w, evidence: e, failed: !e }));
    return () => ctl.abort();
  }, [gen, chainKey]);

  const shown = useMemo(() => {
    if (!gen?.receipt) return null;
    const r = gen.receipt.receipt;
    const receipt: SignedReceiptV1 = {
      ...gen.receipt,
      receipt: { ...r, ...(edit === "model" ? { model: otherModel(r.model) } : edit === "tokens" ? { completionTokens: r.completionTokens + 1 } : {}) },
    };
    const cs = gen.countersignature;
    const countersignature = cs && edit === "bill" ? { ...cs, billedMicro: String(BigInt(cs.billedMicro) + 1n) } : cs;
    // The gateway sends the proof without its leaf, so the leaf is computed here, from the receipt being checked.
    const anchor = gen.anchor && { ...gen.anchor, leaf: receiptLeaf(receiptV1Hash(receipt.receipt)) };
    const result = checkReceipt({ receipt, countersignature, anchor, expect: { provider: gen.provider, requestId: gen.id } });
    const steps = anchor ? foldProof(anchor.leaf, anchor.proof) : null;
    return { r: receipt.receipt, sig: receipt.signature, cs: countersignature, checks: result.checks.filter((c) => c.ok !== null), steps };
  }, [gen, edit]);

  const ok = (k: string) => shown?.checks.find((c) => c.key === k)?.ok;
  const solana = chain?.evidence;
  const waiting = chain?.failed ? "no answer" : "reading";
  // The two checks that read Solana. `ok: null` is a plain statement, neither a pass nor a fail.
  // An unregistered key is a fault only for an independent provider: CUSP's own nodes may run without a registration.
  const registered = !solana ? null : solana.keyProvider !== null ? solana.keyProvider === shown?.r.provider : chain?.who?.operator === "independent" ? false : null;
  const sameRoot = !solana || !shown?.steps ? null : solana.root !== null && shown.steps.at(-1) === solana.root;
  const rows: { key: string; label: string; ok: boolean | null; says?: string }[] = shown
    ? [
        ...shown.checks,
        { key: "registered", label: "Signing key registered on Solana", ok: registered, says: solana ? "not registered" : waiting },
        ...(shown.steps ? [{ key: "chain-root", label: "Same root as the one on Solana", ok: sameRoot, says: waiting }] : []),
      ]
    : [];
  const failed = rows.filter((c) => c.ok === false).length;
  const passed = rows.filter((c) => c.ok).length;
  const word = (v: boolean | null | undefined, yes: string, no: string, wait: string) => (v === true ? yes : v === false ? no : wait);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = input.trim();
    if (!v) return;
    setEdit("none");
    setId(v);
    setAttempt((n) => n + 1);
  };

  const nodeOk = ok("signature");
  const csOk = ok("countersignature") === undefined ? undefined : Boolean(ok("countersignature") && ok("covers"));
  // Solana's own copy of the root decides once it is read; until then the proof against the gateway's copy does.
  const anchorOk = sameRoot ?? ok("anchor");
  const stages = shown
    ? [
        { t: "You send a request", v: hexShort(shown.r.requestHash), d: "Its hash goes into the receipt.", s: "hashed", bad: false },
        { t: chain?.who ? `${chain.who.name} signs` : "The node signs", v: addr(shown.r.signer, 5), d: "Model, build, tokens and both hashes.", s: word(nodeOk, "signature matches", "signature fails", "not checked"), bad: nodeOk === false },
        { t: "CUSP countersigns", v: shown.cs ? `${shown.cs.billedMicro} µUSDC` : "none", d: "The receipt's hash and your bill.", s: word(csOk, "signature matches", "does not match", "not present"), bad: csOk === false },
        { t: "Solana keeps the root", v: gen?.anchor ? hexShort(gen.anchor.root) : "next hourly root", d: "One root covers the hour's receipts.", s: word(anchorOk, sameRoot ? "read from Solana, matches" : "included", "does not match", "waiting for the hour"), bad: anchorOk === false },
      ]
    : [];

  return (
    <section className={styles.panel} aria-label="Check a receipt">
      <header className={styles.panelHead}>
        <span>Receipt {shown ? hexShort(id, 6) : ""}</span>
        <span role="status" className={failed ? styles.badWord : shown ? styles.liveWord : styles.mutedWord}>
          {loading ? "Reading" : !shown ? "Unavailable" : failed ? `${failed} check${failed === 1 ? " fails" : "s fail"}` : `${passed} checks pass`}
        </span>
      </header>

      {loading ? (
        <div className={styles.labLoading} aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className={styles.skeleton} style={{ height: 88 }} />
          ))}
        </div>
      ) : !shown ? (
        <div className={styles.state} role="alert">
          <p>{got?.error}</p>
          <button
            type="button"
            className={styles.smallButton}
            onClick={() => {
              setId(EXAMPLE);
              setAttempt((n) => n + 1);
            }}
          >
            {id === EXAMPLE ? "Try again" : "Show the example"}
          </button>
        </div>
      ) : (
        <>
          <ol className={styles.stages}>
            {stages.map((s, i) => (
              <li key={s.t} data-bad={s.bad || undefined}>
                <span className={styles.stageNo} aria-hidden="true">
                  {i + 1}
                </span>
                <b>{s.t}</b>
                <code>{s.v}</code>
                <span className={styles.stageText}>{s.d}</span>
                <span className={styles.stageState}>{s.s}</span>
              </li>
            ))}
          </ol>

          <div className={styles.tamper}>
            <span className={styles.tamperLabel}>Try to change it</span>
            <div className={styles.tamperRow} role="group" aria-label="Change one value of the receipt">
              {EDITS.map((e) => (
                <button key={e.id} type="button" className={styles.pick} aria-pressed={edit === e.id} disabled={e.id === "bill" && !shown.cs} onClick={() => setEdit(e.id)}>
                  {e.label}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.lab}>
            <dl className={styles.fields}>
              {[
                { k: "model", v: shown.r.model, hot: edit === "model" },
                { k: "provider", v: addr(shown.r.provider, 6) },
                { k: "manifestRoot", v: hexShort(shown.r.manifestRoot) },
                { k: "quantization", v: shown.r.quantization },
                { k: "tokens", v: `${shown.r.promptTokens} in, ${shown.r.completionTokens} out`, hot: edit === "tokens" },
                { k: "responseHash", v: hexShort(shown.r.responseHash) },
                { k: "billed", v: shown.cs ? `${shown.cs.billedMicro} µUSDC` : "–", hot: edit === "bill" },
                { k: "signature", v: hexShort(shown.sig) },
              ].map((f) => (
                <div key={f.k} data-hot={f.hot || undefined}>
                  <dt>{f.k}</dt>
                  <dd>{f.v}</dd>
                </div>
              ))}
            </dl>
            <ul className={styles.checks} aria-label="Checks run in this browser">
              {rows.map((c) => (
                <li key={c.key} data-bad={c.ok === false || undefined} data-quiet={c.ok === null || undefined}>
                  <span>{c.label}</span>
                  <b>{c.ok === null ? c.says : c.ok ? "pass" : "fail"}</b>
                </li>
              ))}
            </ul>
          </div>
          {proof ? <ProofPath anchor={gen?.anchor ?? null} steps={shown.steps} solana={solana ? solana.root : undefined} failed={!!chain?.failed} onRetry={() => setRereads((n) => n + 1)} /> : null}
        </>
      )}

      <form className={styles.lookup} onSubmit={submit}>
        <label htmlFor="receipt-id">Check another</label>
        <input id="receipt-id" value={input} onChange={(e) => setInput(e.target.value)} placeholder="cusp.requestId" autoComplete="off" autoCapitalize="off" spellCheck={false} />
        <button type="submit" className={styles.smallButton}>
          Check
        </button>
      </form>
      <footer className={styles.panelFoot}>
        <span>A lookup by id cannot see the text. Your client holds the request and the answer, so it also checks both hashes.</span>
        {gen?.anchor?.signature ? (
          <a href={explorerUrl("tx", gen.anchor.signature)} target="_blank" rel="noreferrer">
            Root on Solana
          </a>
        ) : null}
      </footer>
    </section>
  );
}
