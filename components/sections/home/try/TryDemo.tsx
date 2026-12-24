"use client";

/**
 * "Try it, then check the receipt": one real request through the CUSP gateway from the home page. The answer streams
 * into the left pane; the receipt the node signed for that exact answer fills the right (brand) pane, and this
 * browser runs the receipt checks one by one (lib/cusp/receipt.ts, the same checks the app runs).
 *
 * The request goes to the site's own route (app/api/try/route.ts), which holds the demo key and the limits. When the
 * route says no (busy, daily cap, offline) the page shows a recent real exchange (public/demo/recent-receipt.json)
 * and checks that instead. The panes are never empty: before the first run they show that recent exchange too.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { useGateway } from "@/components/sections/home/useGateway";
import { checkReceipt, type ReceiptCheck } from "@/lib/cusp/receipt";
import { ChatAssembler, SseParser } from "@/lib/cusp/stream";
import { DEMO_PROMPT_MAX, demoRequest } from "./request";
import styles from "./TryDemo.module.css";

const CHIPS = [
  "Explain a signed receipt in two sentences.",
  "Write a haiku about open models.",
  "Give me a regex that matches a UUID.",
  "What is time to first token, in one line?",
];

/** The checks shown, in order, with the words used on this page. */
const SHOWN: { key: string; label: string }[] = [
  { key: "signature", label: "Node signature" },
  { key: "response", label: "Answer matches what the node signed" },
  { key: "request", label: "Request matches what the node signed" },
  { key: "countersignature", label: "Gateway countersignature" },
  { key: "covers", label: "Countersignature covers this receipt" },
  { key: "model", label: "Model matches the receipt" },
];

type Meta = {
  requestId: string;
  provider: string;
  model: string;
  manifestRoot: string;
  tier: string;
  costMicro: string | number;
  receipt: { receipt: { ttftMs?: number; completionTokens?: number; promptTokens?: number; signer: string }; signature: string };
  countersignature?: unknown;
};

type Phase = "recent" | "sending" | "streaming" | "checking" | "done" | "fallback";

type Run = {
  phase: Phase;
  prompt: string;
  text: string;
  meta: Meta | null;
  checks: (ReceiptCheck & { shown: string })[];
  revealed: number;
  firstTokenMs: number | null;
  note: string;
};

const blank: Run = { phase: "recent", prompt: "", text: "", meta: null, checks: [], revealed: 0, firstTokenMs: null, note: "" };

const short = (s: string, a = 4, b = 4) => (s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s);
const usdc = (micro: string | number) => `${(Number(micro) / 1e6).toFixed(6)} USDC`;
const modelName = (id: string) => id.split("/").pop() ?? id;

function runChecks(a: ChatAssembler, prompt: string): (ReceiptCheck & { shown: string })[] {
  const m = a.meta as unknown as Meta | null;
  if (!m?.receipt) return [];
  const r = checkReceipt({
    receipt: m.receipt as never,
    countersignature: (m.countersignature ?? null) as never,
    // The node hashes the request as routed: cusp/auto resolves to the model in the receipt.
    request: { ...demoRequest(m.model, prompt), seed: null },
    response: a.assembled(),
    expect: { provider: m.provider, model: m.model, manifestRoot: m.manifestRoot, requestId: m.requestId },
  });
  return SHOWN.flatMap(({ key, label }) => {
    const c = r.checks.find((x) => x.key === key);
    return c && c.ok !== null ? [{ ...c, shown: label }] : [];
  });
}

async function readRecent(): Promise<{ a: ChatAssembler; prompt: string } | null> {
  try {
    const j = (await (await fetch("/demo/recent-receipt.json", { cache: "force-cache" })).json()) as { prompt: string; sse: string };
    const p = new SseParser();
    const a = new ChatAssembler();
    for (const d of [...p.push(j.sse), ...p.flush()]) a.pushData(d);
    return a.meta ? { a, prompt: j.prompt } : null;
  } catch {
    return null;
  }
}

export function TryDemo() {
  const live = useGateway();
  const [prompt, setPrompt] = useState(CHIPS[0]!);
  const [model, setModel] = useState("cusp/auto");
  const [run, setRun] = useState<Run>(blank);
  const busy = run.phase === "sending" || run.phase === "streaming" || run.phase === "checking";
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const reveal = useCallback((checks: Run["checks"], base: Omit<Run, "checks" | "revealed">) => {
    if (timer.current) clearInterval(timer.current);
    setRun({ ...base, checks, revealed: 0 });
    let i = 0;
    timer.current = setInterval(() => {
      i += 1;
      setRun((r) => ({ ...r, revealed: i, phase: i >= checks.length ? (base.phase === "checking" ? "done" : base.phase) : r.phase }));
      if (i >= checks.length && timer.current) clearInterval(timer.current);
    }, 260);
  }, []);

  const showRecent = useCallback(
    async (phase: "recent" | "fallback", note: string) => {
      const got = await readRecent();
      if (!got) {
        setRun({ ...blank, phase, note: "The demo is resting. Run it again in a minute." });
        return;
      }
      const r = got.a.meta as unknown as Meta;
      reveal(runChecks(got.a, got.prompt), {
        phase,
        prompt: got.prompt,
        text: got.a.text,
        meta: r,
        firstTokenMs: r.receipt.receipt.ttftMs ?? null,
        note,
      });
    },
    [reveal],
  );

  useEffect(() => {
    void showRecent("recent", "");
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [showRecent]);

  const models = live.models.filter((m) => m.endpoints > 0);

  async function onRun(e: FormEvent) {
    e.preventDefault();
    const p = prompt.trim();
    if (!p || busy) return;
    if (timer.current) clearInterval(timer.current);
    setRun({ ...blank, phase: "sending", prompt: p });
    const t0 = performance.now();
    let res: Response;
    try {
      res = await fetch("/api/try", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: p, model }) });
    } catch {
      return showRecent("fallback", "The demo could not reach the network just now, so here is a recent real answer and its receipt.");
    }
    if (!res.ok || !res.body || !res.headers.get("content-type")?.includes("text/event-stream")) {
      const why = await res.json().catch(() => ({ reason: "busy" }));
      const note =
        why.reason === "cap"
          ? "Today's demo allowance is used up, so here is a recent real answer and its receipt."
          : "The demo is busy right now, so here is a recent real answer and its receipt.";
      return showRecent("fallback", note);
    }

    const parser = new SseParser();
    const a = new ChatAssembler();
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let first: number | null = null;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const d of parser.push(dec.decode(value, { stream: true }))) {
          if (a.pushData(d) && first === null) first = Math.round(performance.now() - t0);
        }
        setRun((r) => ({ ...r, phase: "streaming", text: a.text, firstTokenMs: first }));
      }
      for (const d of parser.flush()) a.pushData(d);
    } catch {
      /* a cut stream is handled below */
    }
    if (!a.meta) return showRecent("fallback", "The answer was cut short, so here is a recent real answer and its receipt.");
    const m = a.meta as unknown as Meta;
    reveal(runChecks(a, p), { phase: "checking", prompt: p, text: a.text, meta: m, firstTokenMs: first, note: "" });
  }

  const m = run.meta;
  const rc = m?.receipt.receipt;
  const allOk = run.checks.length > 0 && run.revealed >= run.checks.length && run.checks.every((c) => c.ok);
  const status =
    run.phase === "sending"
      ? "Routing…"
      : run.phase === "streaming"
        ? "Streaming"
        : run.phase === "recent" || run.phase === "fallback"
          ? "Recent answer"
          : "Your answer";

  return (
    <div className={styles.try}>
      <header className={styles.head}>
        <h2 className={styles.title}>Try it, then check the receipt</h2>
        <p className={styles.lede}>
          Send one real request through CUSP. The answer streams on the left, and the receipt the node signed for it
          appears on the right. Your browser checks every signature.
        </p>
      </header>

      <form className={styles.composer} onSubmit={onRun}>
        <label className={styles.fieldLabel} htmlFor="try-prompt">
          Prompt
        </label>
        <div className={styles.inputRow}>
          <textarea
            id="try-prompt"
            className={styles.input}
            value={prompt}
            maxLength={DEMO_PROMPT_MAX}
            rows={2}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div className={styles.controls}>
            <label className={styles.srOnly} htmlFor="try-model">
              Model
            </label>
            <select id="try-model" className={styles.select} value={model} onChange={(e) => setModel(e.target.value)}>
              <option value="cusp/auto">cusp/auto</option>
              {models.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.id}
                </option>
              ))}
            </select>
            <Button type="submit" variant="primary" arrow disabled={busy} className={styles.run}>
              {busy ? "Running" : "Run"}
            </Button>
          </div>
        </div>
        <div className={styles.chips}>
          {CHIPS.map((c) => (
            <button key={c} type="button" className={styles.chip} data-on={c === prompt || undefined} onClick={() => setPrompt(c)}>
              {c}
            </button>
          ))}
        </div>
      </form>

      {run.note ? (
        <p className={styles.note} role="status">
          {run.note}
        </p>
      ) : null}

      <div className={styles.panes}>
        <section className={styles.answer} aria-live="polite" aria-busy={busy}>
          <div className={styles.paneHead}>
            <span>{status}</span>
            <span className={styles.paneMeta}>{m ? modelName(m.model) : model === "cusp/auto" ? "cusp/auto" : modelName(model)}</span>
          </div>
          <p className={styles.asked}>{run.prompt || prompt}</p>
          <div className={styles.answerText} data-phase={run.phase}>
            {run.text || (run.phase === "sending" ? "Finding the best live endpoint…" : "")}
            {run.phase === "streaming" || run.phase === "sending" ? <span className={styles.caret} aria-hidden="true" /> : null}
          </div>
          <div className={styles.paneFoot}>
            {run.phase === "recent" || run.phase === "fallback" ? (
              <span>A recent answer through CUSP</span>
            ) : (
              <span>
                First token in your browser <b>{run.firstTokenMs !== null ? `${run.firstTokenMs.toLocaleString("en-US")} ms` : "…"}</b>
              </span>
            )}
            {rc?.completionTokens ? (
              <span>
                <b>{rc.completionTokens}</b> tokens out
              </span>
            ) : null}
          </div>
        </section>

        <section className={styles.receipt} aria-label="Signed receipt">
          <div className={styles.receiptHead}>
            <span>Receipt</span>
            <span className={styles.tier}>{m ? `tier ${m.tier}` : "waiting"}</span>
          </div>
          <dl className={styles.fields}>
            <div>
              <dt>model</dt>
              <dd>{m ? modelName(m.model) : "…"}</dd>
            </div>
            <div>
              <dt>provider</dt>
              <dd>{m ? short(m.provider) : "…"}</dd>
            </div>
            <div>
              <dt>cost</dt>
              <dd>{m ? usdc(m.costMicro) : "…"}</dd>
            </div>
            <div>
              <dt>first token</dt>
              <dd>{rc?.ttftMs ? `${rc.ttftMs} ms at the node` : "…"}</dd>
            </div>
            <div>
              <dt>signature</dt>
              <dd>{m ? short(m.receipt.signature, 6, 6) : "…"}</dd>
            </div>
          </dl>
          <div className={styles.checksHead}>Checked in your browser</div>
          <ol className={styles.checks}>
            {(run.checks.length ? run.checks : SHOWN.map((s) => ({ key: s.key, shown: s.label, ok: null, label: "", detail: "" }))).map((c, i) => {
              const state = i < run.revealed ? (c.ok ? "ok" : "bad") : run.checks.length ? "running" : "idle";
              return (
                <li key={c.key} className={styles.check} data-state={state}>
                  <span className={styles.checkIcon} aria-hidden="true">
                    {state === "ok" ? (
                      <svg viewBox="0 0 16 16" fill="none">
                        <path d="M3 8.5l3 3 7-7.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square" />
                      </svg>
                    ) : state === "bad" ? (
                      <svg viewBox="0 0 16 16" fill="none">
                        <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 16 16" fill="none">
                        <path d="M3 8h10" stroke="currentColor" strokeWidth="1.4" />
                      </svg>
                    )}
                  </span>
                  <span>{c.shown}</span>
                  <span className={styles.checkState}>{state === "ok" ? "pass" : state === "bad" ? "fail" : state === "running" ? "checking" : ""}</span>
                </li>
              );
            })}
          </ol>
          <p className={styles.verdict} data-ok={allOk || undefined}>
            {allOk ? "Signature valid. This answer is exactly what the node signed." : run.checks.length ? "Checking…" : "Run a prompt to see its receipt."}
          </p>
        </section>
      </div>

      <div className={styles.code}>
        <div>
          <h3 className={styles.codeTitle}>Do this from your code</h3>
          <pre className={styles.pre}>
            <code>
              <span className={styles.c}>{"// any chat-completions SDK, pointed at CUSP"}</span>
              {"\n"}
              {'const cusp = new OpenAI({ baseURL: "https://api.cusp.fi/v1", apiKey: CUSP_KEY });'}
              {"\n"}
              {'const res = await cusp.chat.completions.create({ model: "cusp/auto", messages });'}
              {"\n"}
              {"console.log(res.cusp.receipt); "}
              <span className={styles.c}>{"// the signed receipt"}</span>
            </code>
          </pre>
        </div>
        <div className={styles.codeActions}>
          <Button href="/docs/quickstart" variant="primary" arrow>
            Start building
          </Button>
          <Button href="/docs/run-a-node" variant="secondary">
            Run a node
          </Button>
        </div>
      </div>
    </div>
  );
}
