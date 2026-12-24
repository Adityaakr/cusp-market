"use client";

/**
 * A receipt you can inspect (anchor #verification). The receipt v1 fields (sdk/src/receipt-v1.ts) are listed like a
 * timing slip; choosing a field explains what it records and who can check it. Model, weights, quantization, engine,
 * provider and timings come from the leading live endpoint's listing; the request's own values (ids, hashes, token
 * counts) are illustrative and marked so. Under it, the timing strip splits the answer the way the receipt does, and
 * beside it every verification tier with what it proves and what it does not.
 */
import { useState } from "react";
import { TIERS } from "@/lib/cusp/tiers";
import { useGateway } from "./useGateway";
import styles from "./Receipt.module.css";

type Field = { key: string; value: string; live: boolean; what: string };

const short = (s: string, a = 6, b = 4) => (s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s || "–");

export function Receipt() {
  const live = useGateway();
  const e = [...live.endpoints].filter((x) => x.connected).sort((a, b) => (b.scoreBps ?? 0) - (a.scoreBps ?? 0))[0];
  const ttft = e?.ttftMs ?? 240;
  const out = 64;
  const decodeMs = e?.tps ? Math.round((out / e.tps) * 1000) : 340;
  const fields: Field[] = [
    { key: "requestId", value: "01JG7K2W9QH4M3", live: false, what: "The gateway’s id for this request. GET /v1/generation?id= returns this receipt again later, with its anchor proof once the hourly batch lands." },
    { key: "provider", value: short(e?.provider ?? ""), live: !!e, what: "The provider’s authority key on Solana. Its stake, prices and score live on chain under this key." },
    { key: "model", value: e?.model ?? "openai/gpt-oss-20b", live: !!e, what: "The model the node says it served. The router only sends a request to nodes listed for that model." },
    { key: "manifestRoot", value: short(e?.manifestRoot ?? "", 8, 6), live: !!e, what: "A hash over the exact set of weight files the node loaded. Two builds of the same model have different roots, so a swap shows." },
    { key: "quantization", value: e?.quantization || "mxfp4", live: !!e, what: "The number format of the weights. A cheaper quantization cannot hide behind the model’s name." },
    { key: "engine", value: e?.engine || "workers-ai", live: !!e, what: "The inference engine that produced the answer: vLLM, SGLang, llama.cpp, Ollama, MLX, LM Studio, Workers AI or an upstream." },
    { key: "requestHash", value: "9c41…e0b2", live: false, what: "SHA-256 of the request as the node received it. You can hash your own request and compare." },
    { key: "responseHash", value: "77fa…31d8", live: false, what: "SHA-256 of the bytes the node sent. The gateway checks it against what it relayed to you before it signs." },
    { key: "completionTokens", value: String(out), live: false, what: "Tokens the node billed for. On metered models a later recount with the model’s own tokenizer credits any difference back." },
    { key: "ttftMs", value: `${ttft}`, live: !!e?.ttftMs, what: "Milliseconds to the first token, signed by the node. Feeds the provider’s latency score and the board above." },
    { key: "signature", value: "ed25519 · 5e2a…c90f", live: false, what: "The node’s signature over every field above, with its receipt key registered on chain. It cannot deny the claim later." },
    { key: "countersignature", value: "billedMicro 14", live: false, what: "The gateway’s signature over the receipt hash and what it charged you. Pairs the claim with the bill." },
  ];
  const [sel, setSel] = useState("manifestRoot");
  const active = fields.find((f) => f.key === sel) ?? fields[0]!;

  return (
    <div className={styles.grid}>
      <div className={styles.slipWrap}>
        <div className={styles.slip} aria-label="A CUSP receipt, field by field">
          <div className={styles.slipHead}>
            <span>Receipt v1</span>
            <span className={styles.signed}>Signed by the node</span>
          </div>
          <ul className={styles.fields} role="listbox" aria-label="Receipt fields" aria-activedescendant={`rf-${sel}`}>
            {fields.map((f) => (
              <li key={f.key} id={`rf-${f.key}`} role="option" aria-selected={f.key === sel}>
                <button type="button" onClick={() => setSel(f.key)} onMouseEnter={() => setSel(f.key)} onFocus={() => setSel(f.key)}>
                  <span className={styles.k}>{f.key}</span>
                  <span className={styles.leader} aria-hidden="true" />
                  <span className={styles.v}>{f.value}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className={styles.split} aria-label="Timing of this answer">
            <div className={styles.splitBar}>
              <span className={styles.segFirst} style={{ flexGrow: ttft }}>
                <b>first token</b>
              </span>
              <span className={styles.segDecode} style={{ flexGrow: decodeMs }}>
                <b>decode {out} tokens</b>
              </span>
            </div>
            <div className={styles.splitScale}>
              <span>0</span>
              <span className={styles.splitMark} style={{ left: `${(ttft / (ttft + decodeMs)) * 100}%` }}>
                {ttft} ms
              </span>
              <span>{ttft + decodeMs} ms</span>
            </div>
          </div>
        </div>
        <div className={styles.explain} aria-live="polite">
          <p className={styles.explainKey}>
            {active.key}
            <span>{active.live ? "From the live listing" : "Illustrative value"}</span>
          </p>
          <p className={styles.explainText}>{active.what}</p>
        </div>
      </div>

      <ol className={styles.tiers}>
        {TIERS.map((t) => (
          <li key={t.tier}>
            <div className={styles.tierHead}>
              <span className={styles.tierName}>{t.label}</span>
              <span className={styles.tierWho}>{t.appliesTo}</span>
            </div>
            <p className={styles.proves}>{t.proves}</p>
            <p className={styles.not}>
              <span>Does not prove</span> {t.doesNotProve}
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}
