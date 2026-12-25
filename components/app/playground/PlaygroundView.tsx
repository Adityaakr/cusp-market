"use client";

/**
 * Playground, chat first: pick a model, talk to it, and every answer carries the node's signed receipt, checked in
 * this browser against what was sent and what arrived. Routing preferences sit behind a "Routing" disclosure in
 * plain words. With sample data it replays a recorded exchange, whose receipt is checked the same way.
 * `?model=&sort=&max=&tier=&prompt=` prefill it (the command bar links here).
 */
import { answeringModel } from "@cusp/sdk/response";
import { useWallet } from "@solana/wallet-adapter-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { ChatRequest } from "@/lib/cusp/api";
import { BUILD_API_URL } from "@/lib/cusp/config";
import { canClaim, chatErrorMessage, isOutOfCredits } from "@/lib/cusp/credits";
import { pickLiveModel } from "@/lib/cusp/live-model";
import * as fx from "@/lib/cusp/fixtures";
import { addr, microUsdc, ms } from "@/lib/cusp/format";
import { ChatAssembler } from "@/lib/cusp/stream";
import { canTurnOffThinking, cutOffWhileThinking, resumeMessages, thinkingOff, THINKING_ROOM } from "@/lib/cusp/thinking";
import { TIERS } from "@/lib/cusp/tiers";
import { ClaimCredits } from "../account/ClaimCredits";
import { useApi, useQuery } from "../api";
import { Snippets } from "../overview/Snippets";
import { ReceiptCard } from "../receipt/ReceiptCard";
import { ActionButton, ErrorNote, Input, MiniButton, Panel, Segmented, Select, SourceTag, TierTag, TimingRuler, cx, ui } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import { Markdown } from "./Markdown";
import { ModelPicker } from "@/components/developers/ModelPicker";
import styles from "./Playground.module.css";
import { useStickToBottom } from "./useStickToBottom";

type Sort = "" | "price" | "latency";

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

interface Turn {
  prompt: string;
  run: Run;
  /** The reasoning of an answer cut off while thinking, which this turn resumes. */
  resumeFrom?: string;
}

interface SendOptions {
  resumeFrom?: string;
  noThink?: boolean;
}

const SUGGESTIONS = [
  "In two sentences: what does a signed receipt from an inference provider prove, and what does it not prove?",
  "Write a haiku about open models.",
  "Explain what a Merkle proof is to a new developer, with one small example.",
];

const SORTS: { value: Sort; label: string }[] = [
  { value: "", label: "Best reputation" },
  { value: "price", label: "Cheapest" },
  { value: "latency", label: "Fastest" },
];

export function PlaygroundView() {
  const params = useSearchParams();
  const { api, session, signIn, signingIn } = useApi();
  const { publicKey } = useWallet();
  const modal = useWalletModal();
  const models = useQuery((a) => a.models(), []);

  const initialSort = params.get("sort");
  const [model, setModel] = useState(params.get("model") ?? "");
  const [sort, setSort] = useState<Sort>(initialSort === "price" || initialSort === "latency" ? initialSort : "");
  const [max, setMax] = useState(params.get("max") ?? "");
  const [tier, setTier] = useState(params.get("tier") ?? "");
  // Empty: the model's own default (4,096 or more for models that think first), which leaves room for the answer.
  const [maxTokens, setMaxTokens] = useState("");
  const [thinking, setThinking] = useState<"on" | "off">("on");
  const [routing, setRouting] = useState(!!(params.get("sort") || params.get("max") || params.get("tier")));
  const [draft, setDraft] = useState(params.get("prompt") ?? "");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [, force] = useState(0);
  const abort = useRef<AbortController | null>(null);
  const chatCol = useRef<HTMLDivElement>(null);

  // Tokens arrive far faster than the screen draws: render the growing answer at most once a frame.
  const frame = useRef(0);
  const repaint = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      force((n) => n + 1);
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useEffect(() => {
    if (!model && models.data?.length) setModel(pickLiveModel(models.data));
  }, [model, models.data]);

  const provider = useMemo(() => {
    const p: Record<string, unknown> = {};
    if (sort) p.sort = sort;
    const n = Number(max);
    if (max && Number.isFinite(n) && n > 0) p.max_price = { prompt: n, completion: n };
    if (tier) p.min_tier = tier;
    return Object.keys(p).length ? p : null;
  }, [sort, max, tier]);

  const live = api.source === "live";
  const account = useQuery((a) => a.account(session?.token ?? null), [session?.token], { enabled: live && !!session });
  const lowCredits = live && !!session && !!account.data && canClaim(account.data.balance);
  const last = turns[turns.length - 1];
  const busy = !!last && !last.run.done;
  const canSend = !!model && draft.trim().length > 0 && !busy && (!live || !!session);
  const shown = selected ?? (turns.length ? turns.length - 1 : null);
  const focus = shown != null ? turns[shown] : undefined;
  // The composer is docked at the end of the chat column: the bottom is where that end meets the bottom of the window,
  // which is also where the dock sticks, so following the answer never moves the composer.
  const scroller = useStickToBottom(chatCol, busy);

  function buildRequest(prompt: string, opts: SendOptions): ChatRequest {
    const history: ChatRequest["messages"] = [];
    for (const t of turns) {
      if (t.run.error || !t.run.assembler.text) continue;
      history.push({ role: "user", content: t.prompt }, { role: "assistant", content: t.run.assembler.text });
    }
    const asked = [...history, { role: "user", content: prompt }];
    const messages = opts.resumeFrom ? resumeMessages(history, prompt, opts.resumeFrom, model) : opts.noThink ? thinkingOff(asked, model) : asked;
    const r: ChatRequest = { model, messages };
    const mt = Number(maxTokens);
    // Resuming gets room for the answer: a limit too small for it is left out, so the model's default applies.
    if (maxTokens && Number.isFinite(mt) && mt >= (opts.resumeFrom ? THINKING_ROOM : 1)) r.max_tokens = Math.floor(mt);
    if (provider) r.provider = provider;
    return r;
  }

  function update(i: number, patch: Partial<Run>) {
    setTurns((ts) => ts.map((t, j) => (j === i ? { ...t, run: { ...t.run, ...patch } } : t)));
  }

  /**
   * Send a prompt; `replace` resends a failed turn in its own place instead of adding a new one. `resumeFrom` resumes
   * an answer cut off while thinking, from its reasoning; `noThink` turns thinking off where the model has a switch.
   */
  async function send(text = draft, replace?: number, opts: SendOptions = { noThink: thinking === "off" }) {
    const prompt = text.trim();
    if (!prompt) return;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    const run: Run = { request: buildRequest(prompt, opts), assembler: new ChatAssembler(), headers: {}, ttftMs: null, latencyMs: null, done: false, sample: !live, error: null };
    const i = replace ?? turns.length;
    const turn: Turn = { prompt, run, resumeFrom: opts.resumeFrom };
    setTurns((ts) => (replace != null ? ts.map((t, j) => (j === replace ? turn : t)) : [...ts, turn]));
    setSelected(null);
    if (replace == null) setDraft("");
    scroller.follow();
    if (!live) return replay(i, run, ctrl.signal);
    try {
      // The page shows the answer (and its reasoning) as it streams: the turn holds the client's own assembler.
      const onDelta = (a: ChatAssembler) => {
        run.assembler = a;
        repaint();
      };
      const res = await api.chat(session!.token, run.request, { signal: ctrl.signal, onDelta });
      update(i, { assembler: res.assembler, headers: res.headers, ttftMs: res.ttftMs, latencyMs: res.latencyMs, done: true });
    } catch (e) {
      update(i, (e as Error).name === "AbortError" ? { done: true } : { done: true, error: e as Error });
    }
  }

  /** Sample data: replay the recorded exchange for this model, chunk by chunk, at its recorded pace. */
  async function replay(i: number, run: Run, signal: AbortSignal) {
    const ex = fx.playground.find((x) => x.model === model) ?? fx.playground[0]!;
    run.request = { ...ex.request, messages: ex.request.messages, model: ex.model } as ChatRequest;
    update(i, { request: run.request });
    const step = Math.max(12, (ex.latency_ms - ex.ttft_ms) / Math.max(1, ex.chunks.length));
    await new Promise((res) => setTimeout(res, Math.min(ex.ttft_ms, 600)));
    for (const d of ex.chunks) {
      if (signal.aborted) return update(i, { done: true });
      run.assembler.pushData(d);
      repaint();
      await new Promise((res) => setTimeout(res, Math.min(step, 40)));
    }
    update(i, { ttftMs: ex.ttft_ms, latencyMs: ex.latency_ms, done: true });
  }

  function onComposerKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (canSend) void send();
    }
  }

  const needsSignIn = live && !session;
  const signInButton = (
    <ActionButton busy={signingIn} onClick={publicKey ? () => void signIn() : modal.open}>
      {publicKey ? "Sign in to chat" : "Connect a wallet to chat"}
    </ActionButton>
  );

  return (
    <div className={styles.page}>
      <div className={styles.chatCol} ref={chatCol}>
        <div className={styles.toolbar}>
          <div className={styles.toolModel}>
            <ModelPicker field models={models.data ?? null} value={model} onChange={setModel} />
          </div>
          <button type="button" className={cx(styles.toolButton, routing && styles.toolButtonOn)} onClick={() => setRouting((v) => !v)} aria-expanded={routing} aria-controls="pg-routing">
            Routing{provider ? ", custom" : ""}
          </button>
          <span className={styles.toolSpacer} />
          <SourceTag source={api.source} />
          {turns.length ? (
            <MiniButton
              onClick={() => {
                abort.current?.abort();
                setTurns([]);
                setSelected(null);
              }}
            >
              New chat
            </MiniButton>
          ) : null}
        </div>

        {routing ? (
          <div className={styles.routing} id="pg-routing">
            <div className={styles.routingRow}>
              <span className={styles.routingLabel}>Send each request to</span>
              <Segmented label="Routing preference" options={SORTS} value={sort} onChange={setSort} />
            </div>
            <p className={styles.routingHelp}>
              {sort === "price" ? "The provider with the lowest posted price that passes the other limits." : sort === "latency" ? "The provider with the quickest first token recently." : "The provider with the best record: reliability, passed checks and speed, within your price limit."}
            </p>
            <div className={styles.routingGrid}>
              <label className={styles.routingField}>
                <span>Price limit</span>
                <Input inputMode="decimal" placeholder="No limit" value={max} onChange={(e) => setMax(e.target.value)} suffix="USDC / 1M" aria-describedby="pg-max-help" />
                <small id="pg-max-help">Skip providers that charge more than this per million tokens.</small>
              </label>
              <label className={styles.routingField}>
                <span>Only checked providers</span>
                <Select value={tier} onChange={(e) => setTier(e.target.value)}>
                  <option value="">Any provider (every answer is signed)</option>
                  {TIERS.filter((t) => t.tier !== "signed").map((t) => (
                    <option key={t.tier} value={t.tier}>
                      {t.label} or stronger
                    </option>
                  ))}
                </Select>
                <small>
                  How much of a provider&apos;s work has been checked. <Link href="/app/models#tiers" className={ui.linkish}>What each level means</Link>
                </small>
              </label>
              <label className={styles.routingField}>
                <span>Longest answer</span>
                <Input inputMode="numeric" placeholder="Model's default" value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} suffix="tokens" />
                <small>Caps the cost of each answer. Models that think first spend part of it thinking, so leave at least 1,024.</small>
              </label>
              {canTurnOffThinking(model) ? (
                <label className={styles.routingField}>
                  <span>Thinking</span>
                  <Select value={thinking} onChange={(e) => setThinking(e.target.value === "off" ? "off" : "on")}>
                    <option value="on">On: thinks first, better on hard questions</option>
                    <option value="off">Off: answers at once, quicker and cheaper</option>
                  </Select>
                  <small>The model thinks before it answers, and the thinking counts as output.</small>
                </label>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className={styles.thread} aria-live="polite">
          {turns.length === 0 ? (
            <div className={styles.welcome}>
              <h1>Chat with any open model</h1>
              <p>Every answer comes with a receipt signed by the machine that produced it. Your browser checks it as soon as the answer ends.</p>
              <div className={styles.suggestions}>
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" className={styles.suggestion} onClick={() => (needsSignIn ? setDraft(s) : void send(s))}>
                    {s}
                  </button>
                ))}
              </div>
              {!live ? <p className={styles.fine}>Sample data: answers are a recording with a sample receipt. Connect a gateway in Settings to chat for real.</p> : null}
            </div>
          ) : (
            turns.map((t, i) => (
              <TurnView
                key={i}
                turn={t}
                active={i === shown}
                onSelect={() => setSelected(i)}
                model={model}
                onRetry={() => void send(t.prompt, i, { resumeFrom: t.resumeFrom, noThink: thinking === "off" })}
                onContinue={() => void send(t.prompt, undefined, { resumeFrom: t.run.assembler.thinking })}
                onNoThink={() => {
                  setThinking("off");
                  void send(t.prompt, undefined, { noThink: true });
                }}
              />
            ))
          )}
        </div>

        {lowCredits && !(last?.run.error && isOutOfCredits(last.run.error)) ? (
          <div className={styles.creditOffer}>
            <span>Your credits are nearly used up. Claim free credits to keep chatting.</span>
            <ClaimCredits label="Claim free credits" small onClaimed={() => account.reload()} />
          </div>
        ) : null}
        <div className={styles.dock}>
          {scroller.away && turns.length ? (
            <button type="button" className={styles.jump} onClick={scroller.jump}>
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M8 3v10M3.5 8.5 8 13l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Jump to latest
            </button>
          ) : null}
          <div className={styles.composer}>
            {needsSignIn ? (
              <div className={styles.composerGate}>
                <span>Sign in with your wallet to chat. New accounts get free credits.</span>
                {signInButton}
              </div>
            ) : (
              <>
                <textarea
                  className={styles.composerInput}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={onComposerKey}
                  placeholder={live ? "Send a message" : "Send a message (replays a sample answer)"}
                  rows={Math.min(8, Math.max(1, draft.split("\n").length))}
                  aria-label="Message"
                />
                {busy ? (
                  // The same size as Send, so the composer never changes shape while an answer streams.
                  <button type="button" className={styles.sendButton} onClick={() => abort.current?.abort()} aria-label="Stop">
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                      <rect x="1" y="1" width="10" height="10" rx="2" fill="currentColor" />
                    </svg>
                  </button>
                ) : (
                  <button type="button" className={styles.sendButton} onClick={() => void send()} disabled={!canSend} aria-label="Send">
                    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                )}
              </>
            )}
          </div>
          <p className={styles.composerFoot}>{live ? "Billed per token from your credits. Enter sends, Shift+Enter adds a line." : "Enter sends, Shift+Enter adds a line."}</p>
        </div>
      </div>

      <aside className={styles.rail}>
        {focus?.run.done && focus.run.assembler.meta ? (
          <ReceiptCard
            title={turns.length > 1 ? `Receipt for answer ${shown! + 1}` : "Receipt, checked here"}
            receipt={focus.run.assembler.meta.receipt}
            countersignature={focus.run.assembler.meta.countersignature}
            tier={focus.run.assembler.meta.tier}
            costMicro={focus.run.assembler.meta.costMicro}
            request={{ ...focus.run.request, model: answeringModel(focus.run.request, focus.run.assembler.meta), provider: undefined, stream: undefined } as never}
            response={focus.run.assembler.assembled()}
            expect={{
              provider: focus.run.headers["cusp-provider"] ?? focus.run.assembler.meta.provider,
              model: focus.run.headers["cusp-model"] ?? focus.run.assembler.meta.model,
              manifestRoot: focus.run.headers["cusp-manifest-root"] ?? focus.run.assembler.meta.manifestRoot,
              requestId: focus.run.headers["cusp-request-id"] ?? focus.run.assembler.meta.requestId,
            }}
            sample={focus.run.sample}
          />
        ) : (
          <Panel title="Receipt" subtitle="Checked in your browser when an answer ends.">
            <p className={styles.fine}>{busy ? "Waiting for the answer to end…" : "Send a message: its receipt shows here, with what each check means."}</p>
          </Panel>
        )}
        <Panel title="Use it in code" subtitle="Standard chat-completions API. Drop-in: change the base URL and key.">
          <Snippets input={{ baseUrl: api.baseUrl ?? BUILD_API_URL, model: model || pickLiveModel(models.data), provider, prompt: last?.prompt ?? SUGGESTIONS[0]! }} kinds={["ts", "curl", "py"]} />
        </Panel>
      </aside>
    </div>
  );
}

function TurnView({
  turn,
  active,
  onSelect,
  model,
  onRetry,
  onContinue,
  onNoThink,
}: {
  turn: Turn;
  active: boolean;
  onSelect: () => void;
  model: string;
  onRetry: () => void;
  onContinue: () => void;
  onNoThink: () => void;
}) {
  const { run } = turn;
  const a = run.assembler;
  const meta = a.meta;
  const busy = !run.done;
  const answeredBy = meta?.model ?? run.request.model;
  const cutOff = run.done && !run.sample && cutOffWhileThinking({ text: a.text, thinking: a.thinking, finishReason: a.finishReason, completionTokens: a.usage?.completion_tokens ?? null, maxTokens: run.request.max_tokens ?? null });
  return (
    <>
      <div className={styles.user}>{turn.resumeFrom ? "Continue the answer above" : turn.prompt}</div>
      <div className={cx(styles.assistant, active && styles.assistantActive)}>
        {run.sample ? (
          <p className={styles.fine}>
            Sample data: a recorded answer to a fixed prompt{run.request.model !== model ? `, from ${run.request.model} (no recording exists for this model)` : ""}.
          </p>
        ) : null}
        {run.error && isOutOfCredits(run.error) ? (
          <div className={styles.creditOffer}>
            <span>You are out of credits. Claim free credits and this message is sent again.</span>
            <ClaimCredits label="Claim free credits" small onClaimed={onRetry} />
          </div>
        ) : run.error ? (
          <ErrorNote error={new Error(chatErrorMessage(run.error))} onRetry={onRetry} />
        ) : (
          <>
            {a.thinking ? (
              <details className={styles.thinking}>
                <summary>Reasoning</summary>
                <p>{a.thinking}</p>
              </details>
            ) : null}
            {a.text || (run.done && !cutOff) ? (
              <div className={styles.answer}>{a.text ? <Markdown text={a.text} streaming={busy} /> : <span className={ui.muted}>No text in the answer.</span>}</div>
            ) : null}
            {cutOff ? (
              <div className={styles.creditOffer} role="status">
                <span>
                  The model used its whole budget thinking{a.usage ? ` (${a.usage.completion_tokens} tokens)` : ""} and stopped before it answered. Continue picks up from its reasoning
                  {canTurnOffThinking(answeredBy) ? ", or ask again with thinking off for a quick answer." : "."}
                </span>
                <div className={styles.cutOffActions}>
                  <MiniButton onClick={onContinue}>Continue</MiniButton>
                  {canTurnOffThinking(answeredBy) ? <MiniButton onClick={onNoThink}>Ask without thinking</MiniButton> : null}
                </div>
              </div>
            ) : null}
            {run.done && !cutOff && a.text && a.finishReason === "length" ? (
              <p className={styles.fine}>
                The answer stopped at the output limit{a.usage ? ` (${a.usage.completion_tokens} tokens)` : ""}. Raise Longest answer under Routing for a longer one.
              </p>
            ) : null}
            {meta && meta.model !== run.request.model ? (
              <p className={styles.fine}>
                Answered by {meta.model}
                {meta.fallback_reason ? `, fallback from ${run.request.model}: ${meta.fallback_reason}.` : run.request.model === "cusp/auto" ? ", picked by Auto." : `, not the ${run.request.model} you asked for.`}
              </p>
            ) : null}
            {busy ? (
              // While it streams, the row the receipt line will take, at its height, with room kept for the timing
              // ruler below it: the end of an answer adds nothing that pushes the thread or the composer around.
              <div className={styles.pending}>
                <div className={styles.meta} role="status">
                  <span className={styles.caret} aria-hidden="true" />
                  <span>{a.text ? "Writing…" : a.thinking ? "Thinking…" : "Waiting for the first token…"}</span>
                </div>
              </div>
            ) : null}
            {meta && run.done ? (
              <div className={styles.meta}>
                <TierTag tier={meta.tier} />
                <span>{microUsdc(meta.costMicro)}</span>
                <span>{a.usage ? `${a.usage.prompt_tokens} in, ${a.usage.completion_tokens} out` : "—"}</span>
                <span>
                  {ms(run.ttftMs == null ? null : Math.round(run.ttftMs))} first token<span className={ui.vrule} aria-hidden="true" />{ms(run.latencyMs == null ? null : Math.round(run.latencyMs))}
                </span>
                <span>
                  by <Link className={ui.linkish} href={`/app/providers/${meta.provider}`}>{addr(meta.provider, 4)}</Link>
                </span>
                <button type="button" className={styles.metaReceipt} onClick={onSelect} aria-pressed={active}>
                  {active ? "Receipt shown" : "Show receipt"}
                </button>
              </div>
            ) : null}
            {meta && run.done && run.ttftMs != null && run.latencyMs != null ? (
              <TimingRuler
                label="This answer"
                marks={[
                  { at: run.ttftMs, label: "first token" },
                  { at: run.latencyMs, label: "done", finish: true },
                ]}
              />
            ) : !meta && run.done ? (
              <p className={styles.fine}>The stream ended without CUSP&apos;s receipt, so there is nothing to check.</p>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}
