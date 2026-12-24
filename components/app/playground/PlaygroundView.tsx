"use client";

/**
 * Playground: pick a model and routing limits, stream an answer through the gateway, and check the node's signed
 * receipt in this browser against what was sent and what arrived. With sample data it replays a recorded
 * exchange, whose receipt is checked the same way. `?model=&sort=&max=&tier=&prompt=` prefill the form (the
 * command bar links here).
 */
import { useWallet } from "@solana/wallet-adapter-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatRequest } from "@/lib/cusp/api";
import { BUILD_API_URL } from "@/lib/cusp/config";
import * as fx from "@/lib/cusp/fixtures";
import { addr, microUsdc, ms, perM } from "@/lib/cusp/format";
import { ChatAssembler } from "@/lib/cusp/stream";
import { TIERS } from "@/lib/cusp/tiers";
import { useApi, useQuery } from "../api";
import { Snippets } from "../overview/Snippets";
import { ReceiptCard } from "../receipt/ReceiptCard";
import { ActionButton, Empty, ErrorNote, Field, Input, KV, MiniButton, PageHeader, Panel, Select, SourceTag, TierTag, ui } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import pages from "../pages.module.css";
import styles from "./Playground.module.css";

type Sort = "" | "price" | "latency" | "throughput";

interface Run {
  request: ChatRequest;
  assembler: ChatAssembler;
  headers: Record<string, string>;
  ttftMs: number | null;
  latencyMs: number | null;
  done: boolean;
  sample: boolean;
  error: Error | null;
}

const DEFAULT_PROMPT = "In two sentences: what does a signed receipt from an inference provider prove, and what does it not prove?";

export function PlaygroundView() {
  const params = useSearchParams();
  const { api, session, signIn, signingIn } = useApi();
  const { publicKey } = useWallet();
  const modal = useWalletModal();
  const models = useQuery((a) => a.models(), []);

  const [model, setModel] = useState(params.get("model") ?? "");
  const [sort, setSort] = useState<Sort>((params.get("sort") as Sort) ?? "");
  const [max, setMax] = useState(params.get("max") ?? "");
  const [tier, setTier] = useState(params.get("tier") ?? "");
  const [prompt, setPrompt] = useState(params.get("prompt") ?? DEFAULT_PROMPT);
  const [maxTokens, setMaxTokens] = useState("256");
  const [run, setRun] = useState<Run | null>(null);
  const [, force] = useState(0);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!model && models.data?.length) setModel((models.data.find((m) => m.cusp.endpoints > 0) ?? models.data[0]!).id);
  }, [model, models.data]);

  const provider = useMemo(() => {
    const p: Record<string, unknown> = {};
    if (sort) p.sort = sort;
    const n = Number(max);
    if (max && Number.isFinite(n) && n > 0) p.max_price = { prompt: n, completion: n };
    if (tier) p.min_tier = tier;
    return Object.keys(p).length ? p : null;
  }, [sort, max, tier]);

  const request: ChatRequest = useMemo(() => {
    const r: ChatRequest = { model, messages: [{ role: "user", content: prompt }] };
    const mt = Number(maxTokens);
    if (maxTokens && Number.isFinite(mt) && mt > 0) r.max_tokens = Math.floor(mt);
    if (provider) r.provider = provider;
    return r;
  }, [model, prompt, maxTokens, provider]);

  const live = api.source === "live";
  const canSend = !!model && prompt.trim().length > 0 && (!live || !!session);
  const busy = !!run && !run.done;

  async function send() {
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    const assembler = new ChatAssembler();
    const r: Run = { request, assembler, headers: {}, ttftMs: null, latencyMs: null, done: false, sample: !live, error: null };
    setRun(r);
    if (!live) return replay(r, ctrl.signal);
    try {
      const res = await api.chat(session!.token, request, { signal: ctrl.signal, onDelta: () => force((n) => n + 1) });
      setRun({ ...r, assembler: res.assembler, headers: res.headers, ttftMs: res.ttftMs, latencyMs: res.latencyMs, done: true });
    } catch (e) {
      if ((e as Error).name === "AbortError") return setRun({ ...r, done: true });
      setRun({ ...r, done: true, error: e as Error });
    }
  }

  /** Sample data: replay the recorded exchange for this model, chunk by chunk, at its recorded pace. */
  async function replay(r: Run, signal: AbortSignal) {
    const ex = fx.playground.find((x) => x.model === model) ?? fx.playground[0]!;
    r.request = { ...ex.request, messages: ex.request.messages, model: ex.model } as ChatRequest;
    const step = Math.max(12, (ex.latency_ms - ex.ttft_ms) / Math.max(1, ex.chunks.length));
    await new Promise((res) => setTimeout(res, Math.min(ex.ttft_ms, 600)));
    for (const d of ex.chunks) {
      if (signal.aborted) return;
      r.assembler.pushData(d);
      force((n) => n + 1);
      await new Promise((res) => setTimeout(res, Math.min(step, 40)));
    }
    setRun({ ...r, ttftMs: ex.ttft_ms, latencyMs: ex.latency_ms, done: true });
  }

  const a = run?.assembler;
  const meta = a?.meta ?? null;
  const sentRequest = run ? { ...run.request, provider: undefined, stream: undefined } : null;
  const sampleModelMismatch = !live && run?.sample && run.request.model !== model;

  return (
    <>
      <PageHeader
        eyebrow="developer"
        title="Playground"
        tag={<SourceTag source={api.source} />}
        description="Send a prompt through the network and watch the answer stream. When it finishes, your browser checks the node's signed receipt against what you sent and what arrived."
      />

      <section className={pages.section}>
        <div className={styles.grid}>
          <div className={pages.col}>
            <Panel title="Request">
              <div className={pages.form}>
                <Field label="Model" htmlFor="pg-model">
                  <Select id="pg-model" value={model} onChange={(e) => setModel(e.target.value)}>
                    {(models.data ?? []).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} {m.cusp.endpoints ? `· from ${perM(m.cusp.pricing.completion)}/1M out` : "· no live endpoint"}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Prompt" htmlFor="pg-prompt">
                  <textarea id="pg-prompt" className={styles.prompt} value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={5} />
                </Field>
                <div className={styles.row3}>
                  <Field label="Route by" htmlFor="pg-sort">
                    <Select id="pg-sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                      <option value="">Best score in budget</option>
                      <option value="price">Lowest price</option>
                      <option value="latency">Fastest first token</option>
                      <option value="throughput">Highest throughput</option>
                    </Select>
                  </Field>
                  <Field label="Max price" htmlFor="pg-max" hint="USDC per 1M tokens">
                    <Input id="pg-max" inputMode="decimal" placeholder="none" value={max} onChange={(e) => setMax(e.target.value)} />
                  </Field>
                  <Field label="Minimum tier" htmlFor="pg-tier">
                    <Select id="pg-tier" value={tier} onChange={(e) => setTier(e.target.value)}>
                      <option value="">Any (signed)</option>
                      {TIERS.filter((t) => t.tier !== "signed").map((t) => (
                        <option key={t.tier} value={t.tier}>
                          {t.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                <Field label="Max output tokens" htmlFor="pg-mt">
                  <Input id="pg-mt" inputMode="numeric" value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} />
                </Field>

                {live && !session ? (
                  publicKey ? (
                    <ActionButton busy={signingIn} onClick={() => void signIn()} full>
                      Sign in to send
                    </ActionButton>
                  ) : (
                    <ActionButton onClick={modal.open} full>
                      Sign in to send
                    </ActionButton>
                  )
                ) : (
                  <div className={styles.sendRow}>
                    <ActionButton onClick={() => void send()} disabled={!canSend} busy={busy} full>
                      {live ? "Send" : "Replay a sample answer"}
                    </ActionButton>
                    {busy ? <MiniButton onClick={() => abort.current?.abort()}>Stop</MiniButton> : null}
                  </div>
                )}
                <p className={pages.fine}>
                  {live ? "Billed per token from your credits at the provider's posted price. New accounts get starter credits." : "Sample data: the answer and its receipt are a recording, signed with a fixed sample key. Connect a gateway in Settings to send real prompts."}
                </p>
              </div>
            </Panel>

            <Panel title="What will be sent" subtitle="The exact body. Routing limits go in the provider field, OpenRouter's names.">
              <pre className={styles.json}>{JSON.stringify({ ...request, stream: true }, null, 2)}</pre>
            </Panel>
          </div>

          <div className={pages.col}>
            <Panel
              title="Answer"
              actions={meta ? <TierTag tier={meta.tier} /> : undefined}
              subtitle={run ? (run.sample ? "Sample replay" : busy ? "Streaming…" : run.error ? "Failed" : "Done") : undefined}
            >
              {!run ? (
                <Empty title="Nothing sent yet">The answer streams here, then the receipt is checked below it.</Empty>
              ) : run.error ? (
                <ErrorNote error={run.error} onRetry={() => void send()} />
              ) : (
                <div className={pages.stack}>
                  {sampleModelMismatch ? <p className={pages.fine}>No recording exists for this model, so this replays the {run.request.model} recording.</p> : null}
                  {a?.thinking ? (
                    <details className={styles.thinking}>
                      <summary>Reasoning</summary>
                      <p>{a.thinking}</p>
                    </details>
                  ) : null}
                  <div className={styles.answer} aria-live="polite">
                    {a?.text || (busy ? <span className={ui.muted}>Waiting for the first token…</span> : <span className={ui.muted}>No text in the answer.</span>)}
                    {busy ? <span className={styles.caret} aria-hidden="true" /> : null}
                  </div>
                  {meta ? (
                    <KV
                      rows={[
                        ["Served by", <Link key="p" className={ui.linkish} href={`/app/providers/${meta.provider}`}>{addr(meta.provider, 6)}</Link>],
                        ["Model", meta.model],
                        ["Cost", microUsdc(meta.costMicro)],
                        ["Tokens", a?.usage ? `${a.usage.prompt_tokens} in · ${a.usage.completion_tokens} out` : "—"],
                        ["First token / total", `${ms(run.ttftMs == null ? null : Math.round(run.ttftMs))} / ${ms(run.latencyMs == null ? null : Math.round(run.latencyMs))}`],
                        ["Request id", <span key="r" className={ui.mono}>{meta.requestId}</span>],
                      ]}
                    />
                  ) : run.done ? (
                    <p className={pages.fine}>The stream ended without CUSP's receipt chunk, so there is nothing to check.</p>
                  ) : null}
                </div>
              )}
            </Panel>

            {meta && run?.done ? (
              <ReceiptCard
                title="Receipt, checked here"
                receipt={meta.receipt}
                countersignature={meta.countersignature}
                tier={meta.tier}
                costMicro={meta.costMicro}
                request={sentRequest as never}
                response={a!.assembled()}
                expect={{ provider: run.headers["cusp-provider"] ?? meta.provider, model: run.headers["cusp-model"] ?? meta.model, manifestRoot: run.headers["cusp-manifest-root"] ?? meta.manifestRoot, requestId: run.headers["cusp-request-id"] ?? meta.requestId }}
                sample={run.sample}
              />
            ) : null}

            <Panel title="The same call in code">
              <Snippets input={{ baseUrl: api.baseUrl ?? BUILD_API_URL, model: model || "qwen/qwen3-8b", provider, prompt }} kinds={["ts", "curl", "py"]} />
            </Panel>
          </div>
        </div>
      </section>
    </>
  );
}
