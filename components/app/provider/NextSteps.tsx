"use client";

/**
 * "Next steps": what stands between a node and paid requests, on the provider's Activity and Nodes pages. It shows
 * while the provider is not registered or not fully routable, reads live data, and goes away once every model the node
 * serves is routed.
 */
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiAdmission, ApiOnboarding, OnboardingNode } from "@/lib/cusp/api-types";
import { explorerUrl } from "@/lib/cusp/config";
import { coinName } from "@/lib/cusp/credits";
import { walletBalances } from "@/lib/cusp/deposit";
import { addr, microUsdc } from "@/lib/cusp/format";
import { isRoutable, latestReport, nextSteps, onboardingMessage, pickNode, type Balances, type Step, type StepState } from "@/lib/cusp/onboarding";
import { STAKE_COINS } from "@/lib/cusp/provider-tx";
import { useApi, useCopy, useQuery } from "../api";
import { useToast } from "../Toast";
import { ActionButton, CheckList, CodeBlock, Field, MiniButton, Panel, Select, cx } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import { OwnerOnly, RegisterForm, TxList, type TxRow } from "./Registration";
import type { ProviderCtx } from "./useProvider";
import pages from "../pages.module.css";
import form from "./Registration.module.css";
import styles from "./NextSteps.module.css";

const POLL_MS = 6_000;
const BALANCE_MS = 15_000;
const STATE_WORD: Record<StepState, string> = { done: "Done", todo: "To do", waiting: "In progress", blocked: "Blocked" };

const COPY: Record<Step["id"], { title: string; why: string }> = {
  node: { title: "Connect your node", why: "Requests go only to nodes that are online. Yours dials out, so you open no ports. It can serve a catalogue model, or any other model that runs on your machine, under your own name." },
  wallet: { title: "Link your wallet", why: "The wallet your node announces holds the stake and receives what you earn, so it should be one you control." },
  fund: { title: "Fund the wallet", why: "SOL pays the network fees. 10 USDC is the stake that backs your answers, and you can unstake it later." },
  register: { title: "Register and post prices", why: "Buyers' requests go only to registered providers with a price for the model." },
  admission: { title: "Pass admission", why: "Canaries come first: test requests that check your model's answers. Then probation, with limited traffic you are paid for, until 7 days, 1,000 requests and 5 different buyers. After that, full traffic." },
};

export function NextSteps({ ctx }: { ctx: ProviderCtx }) {
  const provider = ctx.authority;
  const wanted = useSearchParams().get("node");
  const { connection } = useConnection();
  const toast = useToast();
  const [open, setOpen] = useState(true);
  const [chosen, setChosen] = useState<string | null>(null);
  const [balances, setBalances] = useState<Balances | null>(null);
  /** The registration as it was sent from here, with its explorer links: kept until dismissed. */
  const [sent, setSent] = useState<TxRow[]>([]);
  const record = useQuery((a) => a.onboarding(provider), [provider], { refreshMs: open ? POLL_MS : 60_000, rev: ctx.live.data?.rev });
  const admission = useQuery((a) => a.admission(provider), [provider], { refreshMs: open ? 30_000 : 60_000, rev: ctx.live.data?.rev });

  const loadBalances = useCallback(async () => {
    try {
      setBalances(await walletBalances(connection, new PublicKey(provider), STAKE_COINS.map((c) => c.mint)));
    } catch {
      /* the last reading stays */
    }
  }, [connection, provider]);
  useEffect(() => {
    if (!open) return;
    void loadBalances();
    const t = setInterval(() => void loadBalances(), BALANCE_MS);
    return () => clearInterval(t);
  }, [open, loadBalances]);

  const o = record.source === "live" ? (record.data ?? null) : null;
  const node = o ? pickNode(o, chosen ?? wanted) : null;
  const reports = admission.source === "live" ? (admission.data ?? []) : [];
  const steps = o ? nextSteps(o, node, ctx.mine, balances, reports) : [];
  const ready = !!o && !!balances && (!!admission.data || !!admission.error);
  // Only its owner, or someone sent here by their node's own link, is asked to finish a registered provider's setup.
  const shown = ready && !o.house && (ctx.mine || !!wanted || !o.chain) && !isRoutable(steps, node);

  const reloadDetail = ctx.detail.reload;
  const was = useRef(false);
  useEffect(() => {
    if (!ready) return;
    if (was.current && !shown) {
      toast.push({ tone: "success", title: "Your node is live. Buyers' requests can reach it now." });
      reloadDetail();
    }
    was.current = shown;
    setOpen(shown);
  }, [ready, shown, toast, reloadDetail]);

  const reloadRecord = record.reload;
  const reloadAdmission = admission.reload;
  const refresh = useCallback(() => {
    reloadRecord();
    reloadAdmission();
    reloadDetail();
    void loadBalances();
  }, [reloadRecord, reloadAdmission, reloadDetail, loadBalances]);

  // A price posted or closed on this page reloads the provider: read this record again with it.
  const detail = ctx.detail.data;
  useEffect(() => reloadRecord(), [detail, reloadRecord]);

  // The CLI links to #next-steps, which does not exist yet when the page first loads.
  useEffect(() => {
    if (shown && window.location.hash === "#next-steps") document.getElementById("next-steps")?.scrollIntoView({ block: "start" });
  }, [shown]);

  if (!shown)
    return sent.length && o ? (
      <section className={cx(pages.section, styles.section)}>
        <Panel title="Your node is live" subtitle="Buyers' requests can reach it now." actions={<MiniButton onClick={() => setSent([])}>Dismiss</MiniButton>}>
          <div className={form.block}>
            {o.chain?.status === "active" ? null : <p className={form.lead}>It is on probation: limited traffic you are paid for, until 7 days, 1,000 requests and 5 different buyers. After that, full traffic.</p>}
            <TxList rows={sent} />
          </div>
        </Panel>
      </section>
    ) : null;
  const done = steps.filter((s) => s.state === "done").length;
  const active = steps.find((s) => s.state === "todo") ?? steps.find((s) => s.state !== "done");

  return (
    <section className={cx(pages.section, styles.section)} id="next-steps">
      <Panel title="Next steps" subtitle={`${done} of ${steps.length} done. Your node earns once they all are. This list updates on its own.`}>
        {o.nodes.length > 1 ? (
          <div className={styles.nodePick}>
            <Field label="Node">
              <Select value={node?.signer ?? ""} onChange={(e) => setChosen(e.target.value)} aria-label="Node to set up">
                {o.nodes.map((n) => (
                  <option key={n.signer} value={n.signer}>
                    {addr(n.signer, 6)}, {n.connected ? "online" : "offline"}, {n.registered ? "registered" : "not registered"}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        ) : null}
        <ol className={styles.steps}>
          {steps.map((s, i) => (
            <li key={s.id} className={cx(styles.step, styles[s.state], s === active && styles.active)} aria-current={s === active ? "step" : undefined}>
              <span className={styles.mark} aria-hidden="true">
                {s.state === "done" ? (
                  <svg width="14" height="14" viewBox="0 0 14 14">
                    <path d="M3 7.5 5.8 10 11 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                ) : (
                  i + 1
                )}
              </span>
              <div className={styles.body}>
                <h3 className={styles.title}>
                  {COPY[s.id].title}
                  <span className={styles.state}>{STATE_WORD[s.state]}</span>
                </h3>
                <p className={styles.detail}>{s.detail}</p>
                {s.state === "done" ? null : <p className={styles.why}>{COPY[s.id].why}</p>}
                {s.id === "node" && s.state !== "done" ? <NodeHelp node={node} /> : null}
                {s.id === "wallet" && s.state !== "done" ? <LinkWallet provider={provider} /> : null}
                {s.id === "fund" && s.state !== "done" ? <Fund provider={provider} mine={ctx.mine} fund={o.fund} balances={balances!} onChange={refresh} /> : null}
                {s.id === "register" && s.state === "todo" && node ? <RegisterForm key={node.signer} o={o} node={node} balances={balances!} mine={ctx.mine} onChange={(rows) => { setSent((all) => [...all, ...rows.filter((r) => r.state === "confirmed")]); refresh(); }} /> : null}
                {s.id === "register" && s.state === "done" && sent.length ? <TxList rows={sent} /> : null}
                {s.id === "admission" && s.state !== "done" ? <Checks node={node} reports={reports} /> : null}
              </div>
            </li>
          ))}
        </ol>
      </Panel>
    </section>
  );
}

function NodeHelp({ node }: { node: OnboardingNode | null }) {
  const copy = useCopy();
  if (node?.connected && node.models.some((m) => m.accepted)) return null;
  return <CodeBlock code={node?.connected ? "cusp-node models list             # what is on this machine\ncusp-node models publish <name>   # serve one under your own name" : "cusp-node start"} label="shell" onCopy={(c) => copy(c, "Command copied")} />;
}

/** Shown when the page is about a wallet other than the connected one: connect it, or point the node at this one. */
function LinkWallet({ provider }: { provider: string }) {
  const copy = useCopy();
  const modal = useWalletModal();
  const wallet = useWallet().publicKey?.toBase58();
  return (
    <div className={form.block}>
      <p className={form.lead}>
        The node announces <code>{provider}</code>. If that is your wallet, connect it. If the node made that key for itself, link your own wallet and restart the node:
      </p>
      <CodeBlock code={`cusp-node login --pubkey ${wallet ?? "<your wallet address>"}\ncusp-node restart`} label="shell" onCopy={(c) => copy(c, "Commands copied")} />
      <div className={form.actions}>
        <ActionButton onClick={modal.open}>{wallet ? "Switch wallet" : "Connect wallet"}</ActionButton>
        <span className={pages.fine}>Linking by address keeps your wallet&apos;s key off the node. Until it restarts, a node keeps announcing its old wallet.</span>
      </div>
    </div>
  );
}

function Fund({ provider, mine, fund, balances, onChange }: { provider: string; mine: boolean; fund: ApiOnboarding["fund"]; balances: Balances; onChange: () => void }) {
  const { api, session } = useApi();
  const { connection } = useConnection();
  const copy = useCopy();
  const [busy, setBusy] = useState<"fund" | "sol" | null>(null);
  const [note, setNote] = useState<{ text: string; signature?: string } | null>(null);

  async function act(kind: "fund" | "sol", send: () => Promise<{ signature: string; text: string }>, failed: (e: unknown) => string) {
    setBusy(kind);
    setNote(null);
    try {
      setNote(await send());
      await new Promise((r) => setTimeout(r, 3000));
      onChange();
    } catch (e) {
      setNote({ text: failed(e) });
    } finally {
      setBusy(null);
    }
  }
  const claim = async () => {
    const r = await api.fundProvider(session!.token, provider);
    const parts = [BigInt(r.lamports) > 0n ? `${Number(r.lamports) / 1e9} SOL` : null, BigInt(r.usdc_micro) > 0n ? `${microUsdc(r.usdc_micro, { unit: false })} CUSP USDC` : null].filter(Boolean);
    return { signature: r.signature, text: `Sent ${parts.join(" and ")}. It arrives in a few seconds.` };
  };
  const airdrop = async () => ({ signature: await connection.requestAirdrop(new PublicKey(provider), 500_000_000), text: "Sent 0.5 SOL. It arrives in a few seconds." });

  return (
    <div className={form.block}>
      <p className={form.note}>These are devnet coins with no value. Send only devnet SOL and devnet USDC to this wallet.</p>
      <div className={styles.address}>
        <code>{provider}</code>
        <MiniButton onClick={() => copy(provider, "Address copied")}>Copy</MiniButton>
      </div>
      <dl className={styles.balances}>
        <div>
          <dt>SOL</dt>
          <dd>{(Number(balances.lamports) / 1e9).toFixed(4)}</dd>
        </div>
        {STAKE_COINS.map((c) => (
          <div key={c.mint}>
            <dt>{c.name}</dt>
            <dd>{microUsdc(balances.micro[c.mint] ?? 0n, { unit: false })}</dd>
          </div>
        ))}
      </dl>
      {fund ? (
        <OwnerOnly provider={provider} mine={mine}>
          <div className={form.actions}>
            <ActionButton busy={busy === "fund"} disabled={!!busy} onClick={() => void act("fund", claim, onboardingMessage)}>
              Get SOL and {coinName(fund.mint_name)}
            </ActionButton>
            <span className={pages.fine}>Free, once every 24 hours.</span>
          </div>
        </OwnerOnly>
      ) : null}
      <div className={form.actions}>
        <MiniButton busy={busy === "sol"} disabled={!!busy} onClick={() => void act("sol", airdrop, () => "The public SOL faucet is busy or has reached its limit. Use the SOL faucet page instead.")}>
          Get SOL only
        </MiniButton>
        <a className={form.link} href="https://faucet.solana.com" target="_blank" rel="noreferrer">
          SOL faucet page
        </a>
        <a className={form.link} href="https://faucet.circle.com" target="_blank" rel="noreferrer">
          Get Circle USDC
        </a>
      </div>
      {note ? (
        <p className={form.note} role="status">
          {note.text}{" "}
          {note.signature ? (
            <a className={form.link} href={explorerUrl("tx", note.signature)} target="_blank" rel="noreferrer">
              View transaction
            </a>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

function Checks({ node, reports }: { node: OnboardingNode | null; reports: ApiAdmission[] }) {
  const copy = useCopy();
  const failed = (node?.models ?? []).map((m) => latestReport(reports, m, node!.signer)).filter((r): r is ApiAdmission => !!r && !r.passed);
  if (!failed.length) return null;
  return (
    <div className={form.block}>
      {failed.map((r) => (
        <CheckList
          key={`${r.model}@${r.manifestRoot}`}
          rows={r.checks
            .filter((c) => !c.ok)
            .map((c) => ({
              key: c.name,
              label: c.name,
              ok: c.ok,
              detail: (
                <>
                  {c.detail}
                  {c.fix ? (
                    <>
                      <br />
                      <b>What to fix:</b> {c.fix}
                    </>
                  ) : null}
                </>
              ),
            }))}
        />
      ))}
      <CodeBlock code="cusp-node checks" label="shell" onCopy={(c) => copy(c, "Command copied")} />
    </div>
  );
}
