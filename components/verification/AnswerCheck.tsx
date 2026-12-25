"use client";

/**
 * "Check an answer": anyone pastes a request id or a receipt (in any shape CUSP hands out) and, optionally, the answer
 * they got. The gateway's POST /v1/receipts/verify runs the SDK's `verify` with what only it can add (the provider's
 * registered keys, the hour's anchor and its root on Solana, the request and answer it keeps for 7 days), and returns
 * the evidence it checked. This browser then runs the same `verify` on that evidence itself and says whether it agrees,
 * so the signatures, hashes and times do not rest on the gateway's word. If the gateway cannot be reached, a pasted
 * receipt is still checked here, with the checks that need the gateway marked as not run.
 */
import { useState, type FormEvent } from "react";
import { verify, type AnswerCheck as Check, type AnswerVerdict } from "@cusp/sdk/receipt-verify";
import { apiBase } from "@/lib/site";
import styles from "./AnswerCheck.module.css";

const REQUEST_ID = /^[0-9A-Za-z_-]{6,64}$/;

type Result = {
  checks: Check[];
  ok: boolean;
  requestId: string | null;
  /** How this browser's own run compares with the gateway's. */
  local: { agrees: boolean; differ: string[] } | null;
  /** Set when only this browser could check. */
  offline?: boolean;
};

type GatewayAnswer = { ok: boolean; request_id: string | null; checks: Check[]; evidence: unknown };

const WORD: Record<Check["status"], string> = { pass: "Passes", fail: "Fails", skip: "Not checked" };

/** The checks this browser ran too, where its result differs from the gateway's. */
function compare(gateway: Check[], mine: AnswerVerdict): { agrees: boolean; differ: string[] } {
  const differ = mine.checks.filter((c) => c.status !== "skip").filter((c) => {
    const g = gateway.find((x) => x.id === c.id);
    return g && g.status !== "skip" && g.status !== c.status;
  });
  return { agrees: differ.length === 0, differ: differ.map((c) => c.label) };
}

export function AnswerCheck() {
  const [input, setInput] = useState("");
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    setError(null);
    setResult(null);
    if (!text) return setError("Paste a request id or a receipt first.");
    const isId = REQUEST_ID.test(text);
    let pasted: unknown = null;
    if (!isId) {
      try {
        pasted = JSON.parse(text);
      } catch {
        return setError("That is neither a request id (it looks like 01MAK36W…) nor JSON. Paste the whole receipt or the cusp object.");
      }
    }
    const response = answer.trim() ? answer.trim() : undefined;
    setBusy(true);
    try {
      const res = await fetch(`${apiBase}/v1/receipts/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(isId ? { request_id: text, response } : { receipt: pasted, response }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        if (body?.error?.code === "generation_not_found") return setError("No request has this id. Ids come back with every answer as cusp.requestId.");
        throw new Error(body?.error?.message ?? String(res.status));
      }
      const g = (await res.json()) as GatewayAnswer;
      const mine = g.evidence ? verify(g.evidence, response) : null;
      setResult({ checks: g.checks, ok: g.ok, requestId: g.request_id, local: mine ? compare(g.checks, mine) : null });
    } catch {
      if (isId) return setError("The gateway did not answer. Try again in a moment.");
      // A pasted receipt can still be checked here, without what only the gateway knows.
      const mine = verify(pasted, response);
      setResult({ checks: mine.checks, ok: mine.ok, requestId: mine.requestId, local: null, offline: true });
    } finally {
      setBusy(false);
    }
  };

  const failed = result?.checks.filter((c) => c.status === "fail").length ?? 0;
  const passed = result?.checks.filter((c) => c.status === "pass").length ?? 0;
  const skipped = result?.checks.filter((c) => c.status === "skip").length ?? 0;

  return (
    <section className={styles.panel} aria-label="Check an answer">
      <form className={styles.form} onSubmit={submit}>
        <label htmlFor="answer-receipt">Request id or receipt</label>
        <textarea
          id="answer-receipt"
          className={styles.input}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={'01MAK36WMDB4ARA4C9M0AMJNSF, or { "receipt": … }'}
          rows={4}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
        />
        <label htmlFor="answer-text">
          The answer you got <span className={styles.optional}>optional</span>
        </label>
        <textarea
          id="answer-text"
          className={styles.input}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          placeholder="Its text, or the whole response body"
          rows={2}
          spellCheck={false}
        />
        <div className={styles.actions}>
          <button type="submit" className={styles.button} disabled={busy}>
            {busy ? "Checking" : "Check"}
          </button>
          <span className={styles.hint}>Nothing you paste is stored.</span>
        </div>
      </form>

      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}

      {result ? (
        <div className={styles.result} aria-live="polite">
          <header className={styles.head}>
            <span>{result.requestId ? `Request ${result.requestId}` : "No receipt"}</span>
            <span className={failed ? styles.bad : styles.good}>{failed ? `${failed} check${failed === 1 ? " fails" : "s fail"}` : `${passed} checks pass`}</span>
          </header>
          <ul className={styles.checks}>
            {result.checks.map((c) => (
              <li key={c.id} data-status={c.status}>
                <div className={styles.row}>
                  <b>{c.label}</b>
                  <span className={styles.word}>{WORD[c.status]}</span>
                </div>
                <p>{c.says}</p>
              </li>
            ))}
          </ul>
          <footer className={styles.foot}>
            {result.offline
              ? "The gateway did not answer, so only the checks this browser can run alone are shown."
              : result.local
                ? result.local.agrees
                  ? "This browser ran the signature, hash and timing checks again on the same evidence, with the SDK’s own code, and got the same result."
                  : `This browser got a different result for: ${result.local.differ.join(", ")}.`
                : null}
            {skipped ? ` ${skipped} could not run without more input; a skipped check does not fail the answer.` : ""}
          </footer>
        </div>
      ) : null}
    </section>
  );
}
