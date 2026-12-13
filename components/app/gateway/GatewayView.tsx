"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import type { Block, Channel, Provider, Receipt, ReceiptCheck } from "@/lib/cusp";
import type { ChainCuspClient } from "@/lib/cusp/chain";
import { CHAIN_GATEWAY_URL, CUSP_MODE, SOLANA_RPC_URL } from "@/lib/cusp";
import {
  base58Encode,
  channelAuthMessage,
  estimateTokens,
  modelDigest,
  receiptMessage,
  sign,
  verify,
  voucherMessage,
} from "@/lib/cusp/crypto";
import { addr, price, tokens, usd } from "@/lib/cusp/format";
import type { ChatMessage, GatewayRequest, GatewayResponse } from "@/lib/cusp/gateway";
import { MILLION, valueOf } from "@/lib/cusp/math";
import { modelInfo } from "@/lib/cusp/models";
import { SignInGate } from "../SignInGate";
import { trySign, useAction, useCusp, useCuspQuery, useNow, useSigner } from "../cusp";
import { createSessionKey, loadSessionKey } from "../secrets";
import { useToast } from "../Toast";
import { ActionButton, Empty, Field, Input, KV, Meter, MiniButton, MiniLink, PageHeader, Panel, Segmented, Select, cx, ui } from "../ui";
import styles from "./Gateway.module.css";

type Turn = {
  role: "user" | "assistant";
  content: string;
  receipt?: Receipt;
  checks?: Checks;
  /** Chain mode: the checks the SDK's gateway session ran before signing the voucher. */
  chainChecks?: ReceiptCheck[];
  upstream?: boolean;
  stub?: boolean;
  error?: string;
};
type Checks = { voucher: boolean; gateway: boolean; digest: boolean };

const SUGGESTIONS = ["What is a CUSP claim?", "How did you get paid for this request?", "Hello! Which model are you?"];

export function GatewayView() {
  return (
    <>
      <PageHeader
        eyebrow="gateway"
        title="Redeem claims per request"
        description={
          CUSP_MODE === "chain"
            ? "One OpenAI-compatible endpoint. Lock claims in a payment channel; the provider that serves each request signs a receipt, this browser verifies it, and only then does your session key sign a voucher. The gateway settles vouchers on chain, releasing escrow to the provider."
            : "One OpenAI-compatible endpoint. Lock claims in a payment channel, and every request carries a voucher signed by a session key. The gateway meters tokens, serves the request and signs a receipt that releases escrow to the provider."
        }
        tag={<Badge variant="outline" mono>{CUSP_MODE === "chain" ? `${CHAIN_GATEWAY_URL.replace(/^https?:\/\//, "")}/v1/chat/completions` : "/api/gateway/v1/chat/completions"}</Badge>}
      />
      <SignInGate title="Sign in to use the gateway" body="Sign in with your email or a Solana wallet. Channels are opened with claims your account holds.">
        <Gateway />
      </SignInGate>
    </>
  );
}

function Gateway() {
  const signer = useSigner()!;
  const me = signer.publicKey;
  const now = useNow(2000);
  const params = useSearchParams();
  const channels = useCuspQuery((c) => c.listChannels(me), [me]);
  const blocks = useCuspQuery((c) => c.listBlocks({ status: ["delivering"] }), []);
  const providers = useCuspQuery((c) => c.listProviders(), []);
  const open = (channels.data ?? []).filter((c) => c.status === "open");
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    if (active && open.some((c) => c.id === active)) return;
    setActive(open[0]?.id ?? null);
  }, [open, active]);
  const channel = open.find((c) => c.id === active) ?? null;
  const blockById = new Map((blocks.data ?? []).map((b) => [b.id, b]));
  const block = channel ? blockById.get(channel.blockId) : undefined;
  const provider = block ? providers.data?.find((p) => p.id === block.providerId) : undefined;

  return (
    <div className={styles.layout}>
      <aside className={styles.side}>
        <ChannelPanel
          open={open}
          active={active}
          onSelect={setActive}
          blockById={blockById}
          preselect={params?.get("block") ?? undefined}
          now={now}
          onOpened={(id) => setActive(id)}
        />
        <HowItWorks />
      </aside>
      <div className={styles.main}>
        <Playground channel={channel} block={block} provider={provider} />
      </div>
    </div>
  );
}

function ChannelPanel({
  open,
  active,
  onSelect,
  blockById,
  preselect,
  now,
  onOpened,
}: {
  open: Channel[];
  active: string | null;
  onSelect: (id: string) => void;
  blockById: Map<string, Block>;
  preselect?: string;
  now: number;
  onOpened: (id: string) => void;
}) {
  const { client } = useCusp();
  const signer = useSigner()!;
  const { run, pending } = useAction();
  const holdings = useCuspQuery((c) => c.listHoldings(signer.publicKey), [signer.publicKey]);
  const redeemable = (holdings.data ?? []).filter((h) => {
    const b = blockById.get(h.blockId);
    return h.amount > 0 && b && now >= b.windowStartsAt && now <= b.windowEndsAt;
  });
  const [blockId, setBlockId] = useState(preselect ?? "");
  const [qty, setQty] = useState("1");
  useEffect(() => {
    if ((!blockId || !redeemable.some((h) => h.blockId === blockId)) && redeemable[0]) setBlockId(redeemable[0].blockId);
  }, [blockId, redeemable]);
  const h = redeemable.find((x) => x.blockId === blockId);
  const qTokens = Math.round(Number(qty) * MILLION);
  const showForm = open.length === 0 || pending === "open";
  const [adding, setAdding] = useState(false);

  const openChannel = async () => {
    if (!client || !h) return;
    const kp = createSessionKey();
    let authSignature: string | undefined;
    // Local mode: the wallet signs a message authorising the session key. On chain, opening the channel is
    // itself a transaction the wallet signs, naming the session key as the voucher signer.
    if (client.mode === "local") {
      try {
        authSignature = await trySign(signer, channelAuthMessage(h.blockId, qTokens, kp.address));
      } catch {
        return;
      }
    }
    const ch = await run(
      "open",
      () => client.openChannel(signer, { blockId: h.blockId, quantity: qTokens, sessionKey: kp.address, authSignature }),
      (c) => `Channel opened with ${tokens(c.deposit)}`,
    );
    if (ch) {
      onOpened(ch.id);
      setAdding(false);
    }
  };

  return (
    <Panel title="Payment channel" subtitle="Lock claims once; requests spend them by signed voucher, with no transaction per call.">
      {open.length > 0 ? (
        <ul className={styles.channels}>
          {open.map((c) => {
            const b = blockById.get(c.blockId);
            return (
              <li key={c.id}>
                <button type="button" className={cx(styles.channel, c.id === active && styles.channelActive)} onClick={() => onSelect(c.id)}>
                  <span className={styles.channelTop}>
                    <span className={cx(ui.mono, ui.strong)}>{b?.mint ?? c.blockId}</span>
                    <span className={cx(ui.mono, ui.muted)}>{c.id.length > 16 ? addr(c.id) : c.id}</span>
                  </span>
                  <Meter value={c.spent} max={c.deposit} tone="blue" label="Spent" />
                  <span className={styles.channelMeta}>
                    {(c.deposit - c.spent).toLocaleString("en-US")} tokens left{c.nonce ? ` · voucher #${c.nonce}` : ""} · key {addr(c.sessionKey)}
                    {c.status === "closing" ? " · closing" : ""}
                  </span>
                </button>
                {c.id === active ? (
                  <div className={styles.channelActions}>
                    <MiniButton busy={pending === c.id} onClick={() => client && run(c.id, () => client.closeChannel(signer, c.id), "Channel closed; unspent claims returned")}>
                      Close channel
                    </MiniButton>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {showForm || adding ? (
        redeemable.length === 0 ? (
          <Empty title="No redeemable claims" action={<MiniLink href="/app/resale">Buy claims on resale</MiniLink>}>
            You need claims in a block whose delivery window is open.
          </Empty>
        ) : (
          <div className={styles.openForm}>
            <Field label="Claims">
              <Select value={blockId} onChange={(e) => setBlockId(e.target.value)} aria-label="Claim series">
                {redeemable.map((x) => (
                  <option key={x.blockId} value={x.blockId}>
                    {blockById.get(x.blockId)?.mint} · {tokens(x.amount)} free
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Lock" hint={h ? `Worth ${usd(valueOf(qTokens || 0, blockById.get(h.blockId)?.clearingPrice ?? 0))} at clearing` : undefined}>
              <Input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} suffix="M tok" aria-label="Tokens to lock" />
            </Field>
            <ActionButton full busy={pending === "open"} disabled={!h || !(qTokens > 0) || qTokens > (h?.amount ?? 0)} onClick={openChannel}>
              {h && qTokens > 0 && qTokens <= h.amount ? `Lock ${tokens(qTokens)} in a channel` : "Open channel"}
            </ActionButton>
            <p className={styles.fine}>Creates a session key in this browser. Your account signs once to authorise it.</p>
          </div>
        )
      ) : (
        <button type="button" className={styles.addChannel} onClick={() => setAdding(true)}>
          + Open another channel
        </button>
      )}
    </Panel>
  );
}

const CHAIN_STEPS = [
  ["Route", "The gateway picks a provider holding your claims for the model and forwards the request to its node."],
  ["Receipt", "The provider node signs tokens, latency, the model, its reference weights and hashes of the request and response."],
  ["Verify", "This browser checks that receipt against the provider's registered key and the model registry."],
  ["Voucher", "Only then does your session key sign a voucher for the channel's new cumulative total."],
  ["Settle", "The gateway settles vouchers on chain: claims burn and escrow releases to the provider."],
];

function HowItWorks() {
  if (CUSP_MODE === "chain") return <HowList steps={CHAIN_STEPS} />;
  return (
    <HowList
      steps={[
        ["Voucher", "Your session key signs the channel id and the cumulative tokens it authorises."],
        ["Meter", "The gateway checks the signature and never serves past the voucher."],
        ["Serve", "The provider's endpoint answers with the model named in the claim."],
        ["Receipt", "The gateway signs tokens, latency and verification results."],
        ["Settle", "The receipt burns your claims and releases escrow to the provider."],
      ]}
    />
  );
}

function HowList({ steps }: { steps: string[][] }) {
  return (
    <Panel title="How a request is paid">
      <ol className={styles.how}>
        {steps.map(([t, d], i) => (
          <li key={t}>
            <span className={styles.howNum}>{i + 1}</span>
            <span>
              <b>{t}.</b> {d}
            </span>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

function Typewriter({ text }: { text: string }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    setN(0);
    const step = Math.max(2, Math.round(text.length / 60));
    const t = setInterval(() => setN((x) => (x >= text.length ? (clearInterval(t), x) : x + step)), 16);
    return () => clearInterval(t);
  }, [text]);
  return <>{text.slice(0, n)}</>;
}

function Playground({ channel, block, provider }: { channel: Channel | null; block?: Block; provider?: Provider }) {
  const { client } = useCusp();
  const signer = useSigner();
  const toast = useToast();
  const [tab, setTab] = useState<"chat" | "api">("chat");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [maxTokens, setMaxTokens] = useState(256);
  const scroller = useRef<HTMLDivElement>(null);
  const model = block?.model ?? "";

  useEffect(() => {
    setTurns([]);
  }, [channel?.id]);
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [turns, busy]);

  const send = async (text: string) => {
    if (!client || !channel || !block || !provider || !text.trim() || busy) return;
    const key = loadSessionKey(channel.sessionKey);
    if (!key) {
      toast.push({ tone: "error", title: "This channel's session key is not in this browser. Close it and open a new one." });
      return;
    }
    const history: ChatMessage[] = [...turns.filter((t) => !t.error).map((t) => ({ role: t.role, content: t.content })), { role: "user", content: text.trim() }];
    setTurns((ts) => [...ts, { role: "user", content: text.trim() }]);
    setInput("");
    setBusy(true);
    if (client.mode === "chain" && "redeem" in client && signer) {
      try {
        const r = await (client as ChainCuspClient).redeem({
          owner: signer.publicKey,
          channelId: channel.id,
          sessionSecret: key.secret,
          model,
          messages: history,
          maxTokens,
        });
        setTurns((ts) => [...ts, { role: "assistant", content: r.text, receipt: r.receipt, chainChecks: r.checks, stub: r.stub, upstream: !r.stub }]);
      } catch (e) {
        setTurns((ts) => [...ts, { role: "assistant", content: "", error: e instanceof Error ? e.message : "Request failed" }]);
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      const promptEstimate = estimateTokens(history.map((m) => m.content).join("\n"));
      const left = channel.deposit - channel.spent;
      const cumulative = channel.spent + Math.min(left, promptEstimate + maxTokens);
      const nonce = channel.nonce + 1;
      const voucherSignature = base58Encode(sign(voucherMessage(channel.id, nonce, cumulative), key.secret));
      const body: GatewayRequest = {
        model,
        messages: history,
        max_tokens: maxTokens,
        cusp: {
          channelId: channel.id,
          blockId: block.id,
          providerId: provider.id,
          providerName: provider.name,
          providerLatencyMs: provider.record.latencyP50Ms,
          attestation: provider.attestation,
          nonce,
          cumulative,
          budget: cumulative - channel.spent,
          sessionKey: channel.sessionKey,
          voucherSignature,
        },
      };
      const res = await fetch("/api/gateway/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const json = (await res.json()) as GatewayResponse | { error: { message: string } };
      if (!res.ok || "error" in json) throw new Error("error" in json ? json.error.message : `Gateway returned ${res.status}`);
      const r = json.cusp_receipt;
      const checks: Checks = {
        voucher: verify(r.voucherSignature, voucherMessage(r.channelId, r.nonce, r.cumulative), channel.sessionKey),
        gateway: verify(
          r.gatewaySignature,
          receiptMessage({ ...r, modelDigest: r.verification.modelDigest, spotChecked: r.verification.spotChecked, spotCheckPassed: r.verification.spotCheckPassed, attested: r.verification.attested }),
          r.gatewayKey,
        ),
        digest: r.verification.modelDigest === modelDigest(model),
      };
      const stored = await client.submitReceipt(r);
      setTurns((ts) => [...ts, { role: "assistant", content: json.choices[0].message.content, receipt: stored.value, checks, upstream: json.cusp_upstream }]);
    } catch (e) {
      setTurns((ts) => [...ts, { role: "assistant", content: "", error: e instanceof Error ? e.message : "Request failed" }]);
    } finally {
      setBusy(false);
    }
  };

  const last = [...turns].reverse().find((t) => t.receipt);
  const info = modelInfo(model);

  return (
    <div className={styles.shell}>
      <div className={styles.card}>
        <div className={styles.cardHead}>
          <Segmented
            label="Gateway view"
            value={tab}
            onChange={setTab}
            options={[
              { value: "chat", label: "Playground" },
              { value: "api", label: "API" },
            ]}
          />
          {block ? (
            <span className={styles.modelTag}>
              <span className={styles.modelDot} style={{ background: info.color }} />
              {model} · {provider?.name}
            </span>
          ) : null}
        </div>

        {tab === "chat" ? (
          <>
            <div className={styles.messages} ref={scroller}>
              {!channel ? (
                <div className={styles.placeholder}>
                  <p className="t-title-20">Open a channel to start</p>
                  <p className={cx("t-body-14", ui.muted)}>Pick claims you hold on the left. Each request will spend tokens from the channel.</p>
                </div>
              ) : turns.length === 0 ? (
                <div className={styles.placeholder}>
                  <p className="t-title-20">Send a prompt</p>
                  <p className={cx("t-body-14", ui.muted)}>
                    Served by {provider?.name} running {model}. {price(block?.clearingPrice)} per 1M tokens, paid in claims.
                  </p>
                  <div className={styles.suggestions}>
                    {SUGGESTIONS.map((s) => (
                      <button key={s} type="button" className={styles.suggestion} onClick={() => send(s)}>
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <AnimatePresence initial={false}>
                  {turns.map((t, i) => (
                    <motion.div
                      key={i}
                      className={cx(styles.turn, t.role === "user" ? styles.turnUser : styles.turnBot)}
                      initial={{ opacity: 0, y: 14 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ type: "spring", duration: 0.6, bounce: 0.1 }}
                    >
                      <span className={styles.turnTag}>{t.role === "user" ? "prompt" : t.error ? "error" : t.stub ? "completion · stub model" : t.upstream ? "completion" : "completion · simulated"}</span>
                      {t.error ? (
                        <p className={cx(styles.bubble, styles.bubbleError)}>{t.error}</p>
                      ) : (
                        <p className={styles.bubble}>{t.role === "assistant" && i === turns.length - 1 ? <Typewriter text={t.content} /> : t.content}</p>
                      )}
                      {t.receipt ? (
                        <span className={styles.turnMeta}>
                          {t.receipt.totalTokens.toLocaleString("en-US")} tokens · {t.receipt.latencyMs} ms
                          {CUSP_MODE === "chain"
                            ? ` · ${usd(t.receipt.released)} of claims at clearing`
                            : ` · voucher #${t.receipt.nonce} · ${t.receipt.released > 0 ? `${usd(t.receipt.released)} released` : "covered by advance"}`}
                        </span>
                      ) : null}
                    </motion.div>
                  ))}
                  {busy ? (
                    <motion.div key="busy" className={cx(styles.turn, styles.turnBot)} initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                      <span className={styles.turnTag}>
                        <span className={styles.dots} aria-hidden="true">
                          <i />
                          <i />
                          <i />
                        </span>
                        redeeming
                      </span>
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              )}
            </div>
            <form
              className={styles.composer}
              onSubmit={(e) => {
                e.preventDefault();
                send(input);
              }}
            >
              <textarea
                className={styles.textarea}
                placeholder={channel ? "Ask anything. Enter to send." : "Open a channel first"}
                value={input}
                disabled={!channel || busy}
                rows={2}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send(input);
                  }
                }}
                aria-label="Prompt"
              />
              <div className={styles.composerBar}>
                <label className={styles.maxTok}>
                  max tokens
                  <select value={maxTokens} onChange={(e) => setMaxTokens(Number(e.target.value))} aria-label="Max tokens">
                    {[128, 256, 512, 1024].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="submit" className={styles.send} disabled={!channel || busy || !input.trim()}>
                  Send
                </button>
              </div>
            </form>
          </>
        ) : (
          <ApiSnippet channel={channel} model={model} />
        )}
      </div>

      <AnimatePresence mode="wait">
        {last?.receipt ? <ReceiptCard key={last.receipt.id} receipt={last.receipt} checks={last.checks} chainChecks={last.chainChecks} provider={provider} /> : null}
      </AnimatePresence>
    </div>
  );
}

function ReceiptCard({
  receipt: r,
  checks,
  chainChecks,
  provider,
}: {
  receipt: Receipt;
  checks?: Checks;
  chainChecks?: ReceiptCheck[];
  provider?: Provider;
}) {
  const rows: ReceiptCheck[] = chainChecks ?? [
    { label: "Voucher signature", ok: checks?.voucher ?? null, detail: `session key ${addr(r.voucherSignature, 6)}` },
    { label: "Gateway signature", ok: checks?.gateway ?? null, detail: `gateway ${addr(r.gatewayKey)}` },
    { label: "Model digest", ok: checks?.digest ?? null, detail: `${r.verification.modelDigest.slice(0, 16)}… matches ${r.model}` },
    {
      label: "Spot check",
      ok: r.verification.spotChecked ? Boolean(r.verification.spotCheckPassed) : null,
      detail: r.verification.spotChecked ? "sampled and compared with reference outputs" : "not sampled for this request; checks sample a share of traffic",
    },
    {
      label: "Hardware attestation",
      ok: null,
      detail: r.verification.attested
        ? `${provider?.name ?? "provider"} declares a TEE; CUSP does not verify attestation quotes yet`
        : "provider does not declare attestation; the bond carries the weight",
    },
  ];
  return (
    <motion.section
      className={styles.receipt}
      initial={{ opacity: 0, y: 30, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -10 }}
      transition={{ type: "spring", duration: 0.7, bounce: 0.12 }}
      aria-label="Delivery receipt"
    >
      <div className={styles.receiptHead}>
        <div>
          <p className="t-subtitle">[ verified-model receipt ]</p>
          <p className={cx("t-title-20", styles.receiptId)}>{r.id}</p>
        </div>
        <Badge variant="tag" tone={r.released > 0 ? "green" : "blue"} mono>
          {CUSP_MODE === "chain" ? `${usd(r.released)} of claims` : r.released > 0 ? `${usd(r.released)} escrow released` : "covered by the 30% advance"}
        </Badge>
      </div>
      <div className={styles.receiptGrid}>
        <ul className={styles.checks}>
          {rows.map((row, i) => (
            <motion.li key={row.label} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.1 + i * 0.07 }}>
              <span className={cx(styles.check, row.ok === true && styles.checkOk, row.ok === false && styles.checkBad)} aria-hidden="true">
                {row.ok === true ? "✓" : row.ok === false ? "×" : "–"}
              </span>
              <span className={styles.checkText}>
                <span className={styles.checkLabel}>{row.label}</span>
                <span className={styles.checkDetail}>{row.detail}</span>
              </span>
            </motion.li>
          ))}
        </ul>
        <KV
          rows={[
            ["Model", r.model],
            ["Prompt / completion", `${r.promptTokens} / ${r.completionTokens}`],
            ["Latency", `${r.latencyMs} ms`],
            ["Voucher", r.nonce ? `#${r.nonce} · ≤ ${r.cumulative.toLocaleString("en-US")} tok` : `${r.cumulative.toLocaleString("en-US")} tok cumulative`],
            ["Claims burned", `${r.totalTokens.toLocaleString("en-US")} tok`],
          ]}
        />
      </div>
    </motion.section>
  );
}

function ApiSnippet({ channel, model }: { channel: Channel | null; model: string }) {
  if (CUSP_MODE === "chain") return <ChainApiSnippet model={model} />;
  return <LocalApiSnippet channel={channel} model={model} />;
}

function ChainApiSnippet({ model }: { model: string }) {
  const [mode, setMode] = useState<"key" | "self">("key");
  const modelId = model || "cusp-stub/llama-3.1-8b-instruct";
  const keyCode = `import OpenAI from "openai";

const openai = new OpenAI({ baseURL: "${CHAIN_GATEWAY_URL}/v1", apiKey: process.env.CUSP_API_KEY });
await openai.chat.completions.create({
  model: "${modelId}",
  messages: [{ role: "user", content: "Summarise this ticket." }],
});`;
  const selfCode = `import OpenAI from "openai";
import { createCuspClient, Connection, CuspGatewaySession, signingKeyFromSecret } from "@cusp/sdk";
import { FileVoucherStore } from "@cusp/sdk/node";

const session = new CuspGatewaySession({
  gatewayUrl: "${CHAIN_GATEWAY_URL}",
  owner: wallet.publicKey,                         // owner of the channel
  signer: signingKeyFromSecret(sessionKey),        // the channel's voucher key; it also signs each request
  verifyWith: createCuspClient({ connection: new Connection("${SOLANA_RPC_URL}") }),
  store: new FileVoucherStore(".cusp/session.json"), // resume from your own vouchers after a restart
});

const openai = new OpenAI({ baseURL: "${CHAIN_GATEWAY_URL}/v1", apiKey: "unused", fetch: session.fetch });
await openai.chat.completions.create({
  model: "${modelId}",
  messages: [{ role: "user", content: "Summarise this ticket." }],
});`;
  return (
    <div className={styles.api}>
      <Segmented
        label="Gateway access"
        value={mode}
        onChange={setMode}
        options={[
          { value: "key", label: "API key" },
          { value: "self", label: "Self-custody (advanced)" },
        ]}
      />
      {mode === "key" ? (
        <>
          <p className={cx("t-body-14", ui.muted)}>
            Any OpenAI-compatible client works with only a base URL and a key. API keys are issued with CUSP accounts, which are not live yet: this gateway
            answers a bearer key with 401 and how to sign instead. On this stack, use self-custody.
          </p>
          <pre className={styles.code}>{keyCode}</pre>
        </>
      ) : (
        <>
          <p className={cx("t-body-14", ui.muted)}>
            Pay from your own channel with no account. The SDK&apos;s gateway session signs every request with the channel&apos;s session key, verifies each
            provider-signed receipt, and pays with a voucher only after the check passes. Requests on one channel go one at a time.
          </p>
          <pre className={styles.code}>{selfCode}</pre>
        </>
      )}
      <p className={styles.fine}>
        Market snapshot: <code>GET {CHAIN_GATEWAY_URL}/cusp/market</code>. Models here are served by labelled stub model servers on the local stack.
      </p>
    </div>
  );
}

function LocalApiSnippet({ channel, model }: { channel: Channel | null; model: string }) {
  const [origin, setOrigin] = useState("http://localhost:3020");
  useEffect(() => setOrigin(window.location.origin), []);
  const body = useMemo(
    () =>
      JSON.stringify(
        {
          model: model || "Llama 3.3 70B",
          messages: [{ role: "user", content: "Summarise this ticket." }],
          max_tokens: 256,
          cusp: {
            channelId: channel?.id ?? "chn_…",
            nonce: (channel?.nonce ?? 0) + 1,
            cumulative: (channel?.spent ?? 0) + 400,
            budget: 400,
            sessionKey: channel?.sessionKey ?? "<session key>",
            voucherSignature: "<ed25519 signature by the session key over the channel and cumulative tokens>",
            blockId: channel?.blockId ?? "blk_…",
            providerId: "prv_…",
            providerName: "…",
            providerLatencyMs: 450,
            attestation: false,
          },
        },
        null,
        2,
      ),
    [channel, model],
  );
  return (
    <div className={styles.api}>
      <p className={cx("t-body-14", ui.muted)}>
        Any OpenAI-compatible client works: send a normal chat completion with a <code>cusp</code> voucher. The response carries
        <code> cusp_receipt</code>, signed by the gateway.
      </p>
      <pre className={styles.code}>
        {`curl ${origin}/api/gateway/v1/chat/completions \\
  -H 'content-type: application/json' \\
  -d '${body}'`}
      </pre>
      <p className={styles.fine}>
        Gateway key and versions: <Link className={ui.linkish} href="/api/gateway">GET /api/gateway</Link>. Set CUSP_GATEWAY_UPSTREAM_URL on the server to forward to a real
        OpenAI-compatible model; without it completions are simulated and labelled so.
      </p>
    </div>
  );
}
