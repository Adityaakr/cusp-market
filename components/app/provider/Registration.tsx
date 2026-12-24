"use client";

/**
 * A provider's on-chain registration, signed here with the connected wallet: register and stake, add a node's key, add
 * stake, post prices, re-price, close an offer. The transactions are the ones the CLI prints (sdk/src/provider-tx.ts).
 * The node's receipt key signs through the gateway first, then the wallet signs and sends, so the wallet's key never
 * has to be on the node.
 */
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, type Transaction } from "@solana/web3.js";
import { useState, type ReactNode } from "react";
import type { ApiOnboarding, OnboardingNode } from "@/lib/cusp/api-types";
import { explorerUrl } from "@/lib/cusp/config";
import { addr, microUsdc, perM } from "@/lib/cusp/format";
import { MIN_STAKE_MICRO, missing, onboardingMessage, priceMicro, registerCommand, type Balances } from "@/lib/cusp/onboarding";
import { bytesOfHex, describeTx, modelEntry, pastedTransactions, providerAccount, ProviderTxBuilder, SETTLEMENT_MINT, STAKE_COINS, walletTransaction, type OfferSpec, type ProviderTx } from "@/lib/cusp/provider-tx";
import { useApi, useCopy, useQuery } from "../api";
import { ActionButton, CodeBlock, Empty, Field, Input, MiniButton, Panel, Select, cx, ui } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import type { ProviderCtx } from "./useProvider";
import pages from "../pages.module.css";
import styles from "./Registration.module.css";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The documented example prices, USDC per 1M tokens. */
const EXAMPLE = { in: "0.05", out: "0.20" };

/** Actions a provider takes with its own wallet; anyone else is asked to connect it. */
export function OwnerOnly({ provider, mine, children }: { provider: string; mine: boolean; children: ReactNode }) {
  const { session, signIn, signingIn } = useApi();
  const modal = useWalletModal();
  if (!mine)
    return (
      <div className={styles.actions}>
        <ActionButton onClick={modal.open}>Connect {addr(provider)}</ActionButton>
        <span className={pages.fine}>Only this provider&apos;s own wallet can do this.</span>
      </div>
    );
  if (!session)
    return (
      <div className={styles.actions}>
        <ActionButton busy={signingIn} onClick={() => void signIn()}>
          Sign in
        </ActionButton>
      </div>
    );
  return <>{children}</>;
}

type TxState = "ready" | "preparing" | "wallet" | "pending" | "confirmed" | "failed";
const TX_WORD: Record<TxState, string> = { ready: "Ready", preparing: "Preparing", wallet: "Approve in your wallet", pending: "Pending", confirmed: "Confirmed", failed: "Failed" };
export interface TxRow {
  title: string;
  does: string;
  state: TxState;
  signature?: string;
  error?: string;
}

/** Each transaction, what it does, how far it got and its explorer link. */
export function TxList({ rows }: { rows: TxRow[] }) {
  return (
    <ol className={styles.txs} aria-live="polite">
      {rows.map((r, i) => (
        <li key={i} className={styles.tx}>
          <div className={styles.txHead}>
            <b>
              {rows.length > 1 ? `${i + 1}. ` : ""}
              {r.title}
            </b>
            <span className={cx(styles.txState, r.state === "confirmed" && styles.ok, r.state === "failed" && styles.bad)}>{TX_WORD[r.state]}</span>
            {r.signature ? (
              <a className={styles.link} href={explorerUrl("tx", r.signature)} target="_blank" rel="noreferrer">
                View transaction
              </a>
            ) : null}
          </div>
          <p>{r.error ?? r.does}</p>
        </li>
      ))}
    </ol>
  );
}

/** Signs and sends a provider's transactions in order, stopping at the first that fails. */
function useProviderTxs(provider: string, onChange: (rows: TxRow[]) => void) {
  const { api, session } = useApi();
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const [rows, setRows] = useState<TxRow[] | null>(null);
  const [busy, setBusy] = useState(false);

  async function confirm(signature: string): Promise<void> {
    for (let i = 0; i < 45; i++) {
      // One failed poll says nothing about the transaction.
      const s = await connection.getSignatureStatuses([signature as never]).then((r) => r.value[0], () => null);
      if (s?.err) throw new Error("The network rejected this transaction. Nothing changed.");
      if (s?.confirmationStatus === "confirmed" || s?.confirmationStatus === "finalized") return;
      await sleep(1500);
    }
    throw new Error("Still not confirmed after a minute. Look at the transaction before you try again: it may yet land.");
  }

  /** @returns whether all of them landed. `settled` says when the gateway's record has caught up with the chain. */
  async function run(txs: { row: Pick<TxRow, "title" | "does">; build: () => Promise<Transaction> }[], settled: (o: ApiOnboarding) => boolean): Promise<boolean> {
    if (!publicKey) return false;
    setBusy(true);
    let all: TxRow[] = txs.map((t) => ({ ...t.row, state: "ready" }));
    setRows(all);
    const set = (i: number, p: Partial<TxRow>) => setRows((all = all.map((r, k) => (k === i ? { ...r, ...p } : r))));
    let landed = 0;
    for (const [i, t] of txs.entries()) {
      try {
        set(i, { state: "preparing" });
        const tx = await t.build();
        set(i, { state: "wallet" });
        const signature = await sendTransaction(tx as never, connection as never);
        set(i, { state: "pending", signature });
        await confirm(signature);
        set(i, { state: "confirmed" });
        landed++;
      } catch (e) {
        set(i, { state: "failed", error: onboardingMessage(e) });
        break;
      }
    }
    // The gateway reads the chain through its own RPC, which may be a moment behind. After a failure it is read once,
    // in case the record here was out of date to begin with.
    for (let i = 0; i < (landed ? 8 : 1); i++) {
      await api.syncProvider(provider).catch(() => null);
      const now = await api.onboarding(provider).catch(() => null);
      if (now?.data && settled(now.data)) break;
      if (landed) await sleep(1500);
    }
    setBusy(false);
    onChange(all);
    return landed === txs.length;
  }

  /** The app's own transactions, the node co-signing where its key is added. */
  const send = (plan: ProviderTx[], describe: Parameters<typeof describeTx>[1], settled: (o: ApiOnboarding) => boolean) =>
    run(
      plan.map((p) => ({
        row: describeTx(p, describe),
        build: async () => {
          const tx = walletTransaction(publicKey!, p, (await connection.getLatestBlockhash("confirmed")).blockhash);
          if (p.receiptKey) {
            // The node signs first: a wallet leaves a transaction that already carries a signature unchanged.
            const message = tx.serializeMessage();
            const r = await api.cosign(session!.token, provider, p.receiptKey, btoa(String.fromCharCode(...message)));
            tx.addSignature(new PublicKey(p.receiptKey), bytesOfHex(r.signature));
          }
          return tx;
        },
      })),
      settled,
    );
  return { rows, setRows, busy, run, send, connection, publicKey, session };
}

type Price = { in: string; out: string; cached: string };
/** What was typed. */
type Typed = Partial<Price>;
/** Until it is typed, the cached price is the offer's own where there is one, and never above the input price. */
function priceWith(t: Typed | undefined, d: { in: string; out: string; cached?: string }): Price {
  const input = t?.in ?? d.in;
  const cached = d.cached != null && Number(d.cached) <= Number(input) ? d.cached : input;
  return { in: input, out: t?.out ?? d.out, cached: t?.cached ?? cached };
}

function offerOf(m: OnboardingNode["models"][number], p: Price): OfferSpec | string {
  const [priceIn, priceOut, priceCached] = [priceMicro(p.in), priceMicro(p.out), priceMicro(p.cached)];
  if (priceIn == null || priceOut == null || priceCached == null) return `Enter prices for ${m.id}, in USDC per 1M tokens.`;
  if (priceCached > priceIn) return "The cached price cannot be above the input price.";
  return { model: m.id, manifestRoot: m.manifest_root, priceIn, priceOut, priceCached, contextLength: m.context_length, maxOutput: m.max_output, quantization: m.quantization, supports: m.supports };
}

function PriceFields({ legend, price, onChange, disabled }: { legend: string; price: Price; onChange: (p: Typed) => void; disabled: boolean }) {
  return (
    <fieldset className={styles.price} disabled={disabled}>
      <legend>{legend}, USDC per 1M tokens</legend>
      <div className={styles.grid3}>
        {(["in", "out", "cached"] as const).map((k) => (
          <Field key={k} label={k === "in" ? "Input" : k === "out" ? "Output" : "Cached input"}>
            <Input inputMode="decimal" value={price[k]} onChange={(e) => onChange({ [k]: e.target.value })} />
          </Field>
        ))}
      </div>
    </fieldset>
  );
}

/** The offers, with the first ones for a community model's file also creating its entry on chain. */
async function withEntries(connection: ReturnType<typeof useConnection>["connection"], offers: OfferSpec[], community: ReadonlySet<string>): Promise<{ offers: OfferSpec[]; unknown: string | null }> {
  const found = await connection.getMultipleAccountsInfo(offers.map((x) => new PublicKey(modelEntry(x.manifestRoot))));
  return {
    offers: offers.map((x, i) => (!found[i] && community.has(x.model) ? { ...x, newModel: true } : x)),
    unknown: offers.find((x, i) => !found[i] && !community.has(x.model))?.model ?? null,
  };
}

/** Whatever this provider still lacks for this node, in one form: registration, key, stake, prices. */
export function RegisterForm({ o, node, balances, mine, onChange }: { o: ApiOnboarding; node: OnboardingNode; balances: Balances; mine: boolean; onChange: (rows: TxRow[]) => void }) {
  const copy = useCopy();
  const provider = o.provider;
  const txs = useProviderTxs(provider, onChange);
  const { busy, connection, publicKey, session } = txs;
  const lacks = missing(o, node);
  const staked = BigInt(o.chain?.stake_micro ?? "0");
  const held = (mint: string) => balances.micro[mint] ?? 0n;

  const [name, setName] = useState(`node-${provider.slice(0, 6)}`);
  const [mint, setMint] = useState<string>(o.chain?.stake_mint ?? STAKE_COINS.find((c) => held(c.mint) >= MIN_STAKE_MICRO)?.mint ?? SETTLEMENT_MINT);
  const [stake, setStake] = useState(() => String(Number(MIN_STAKE_MICRO - (lacks.stake ? staked : 0n)) / 1e6));
  const [prices, setPrices] = useState<Record<string, Typed>>({});
  const [checked, setChecked] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const coin = STAKE_COINS.find((c) => c.mint === mint) ?? STAKE_COINS[0];
  const amount = lacks.stake ? priceMicro(stake) : null;
  const priceOf = (id: string) => priceWith(prices[id], EXAMPLE);
  const offers: OfferSpec[] = [];
  let problem: string | null = null;
  if (lacks.provider && (!name.trim() || new TextEncoder().encode(name.trim()).length > 48)) problem = "Give your provider a name of up to 48 characters.";
  else if (lacks.stake && amount == null) problem = "Enter the stake in USDC.";
  else if (lacks.stake && staked + amount! < MIN_STAKE_MICRO) problem = `The smallest stake is ${microUsdc(MIN_STAKE_MICRO)}.`;
  else if (lacks.stake && amount! > held(mint)) problem = `Not enough USDC: the wallet holds ${microUsdc(held(mint), { unit: false })} ${coin.name}.`;
  for (const m of lacks.prices) {
    const x = offerOf(m, priceOf(m.id));
    if (typeof x === "string") problem ??= x;
    else offers.push(x);
  }
  if (lacks.key && !checked) problem ??= "Confirm the node key above.";

  const settled = (now: ApiOnboarding) => {
    const me = now.nodes.find((n) => n.signer === node.signer);
    const l = me && missing(now, me);
    return !!l && !l.key && !l.stake && !l.prices.length;
  };
  const community = new Set(lacks.prices.filter((m) => m.community).map((m) => m.id));
  const planFor = (list: OfferSpec[]) =>
    new ProviderTxBuilder(provider).plan({
      register: lacks.provider ? { name: name.trim(), stake: amount ?? MIN_STAKE_MICRO, mint } : null,
      receiptKey: lacks.key ? node.signer : null,
      addStake: !lacks.provider && lacks.stake && amount ? { amount, mint } : null,
      offers: list,
    });
  let plan: ProviderTx[] = [];
  try {
    // Shown as if every community model were new; what is sent leaves out the entries that exist.
    plan = planFor(offers.map((x) => (community.has(x.model) ? { ...x, newModel: true } : x)));
  } catch {
    /* half-typed values; the problem line says which */
  }
  const describe = { stake: amount, coin: coin.name };

  async function submit() {
    if (!publicKey || !session || problem) return;
    setNote(null);
    // Two things worth knowing before the wallet opens: already registered, and a model the program does not know.
    let ready: ProviderTx[];
    try {
      if (lacks.provider && (await connection.getAccountInfo(new PublicKey(providerAccount(provider))))) {
        setNote("Already registered: this wallet is a provider on chain. Updating this page.");
        await txs.run([], () => true);
        return;
      }
      const entries = await withEntries(connection, offers, community);
      if (entries.unknown) return setNote(`The program has no entry for this build of ${entries.unknown} yet. Serve another build, or publish it under your own name with cusp-node models publish.`);
      ready = planFor(entries.offers);
    } catch (e) {
      return setNote(onboardingMessage(e));
    }
    await txs.send(ready, describe, settled);
  }

  const first = priceOf(lacks.prices[0]?.id ?? "");
  const command = registerCommand({ name, stake, coin: coin.flag, priceIn: first.in, priceOut: first.out, priceCached: first.cached });
  const here = node.cosign || !lacks.key;

  return (
    <div className={styles.block}>
      {lacks.provider ? (
        <div className={styles.grid}>
          <Field label="Provider name" hint="Buyers see it next to your prices.">
            <Input value={name} maxLength={48} onChange={(e) => setName(e.target.value)} disabled={busy} />
          </Field>
        </div>
      ) : null}
      {lacks.stake ? (
        <div className={styles.grid}>
          <Field label="Stake" hint={`At least ${microUsdc(MIN_STAKE_MICRO)}. Unstaking takes 7 days.`}>
            <Input inputMode="decimal" value={stake} onChange={(e) => setStake(e.target.value)} suffix="USDC" disabled={busy} />
          </Field>
          <Field label="Coin" hint="It stays the stake coin for this provider.">
            <Select value={mint} onChange={(e) => setMint(e.target.value)} disabled={busy || !lacks.provider}>
              {STAKE_COINS.map((c) => (
                <option key={c.mint} value={c.mint}>
                  {c.name}, {microUsdc(held(c.mint), { unit: false })} in the wallet
                </option>
              ))}
            </Select>
          </Field>
        </div>
      ) : null}
      {lacks.prices.map((m) => (
        <PriceFields key={m.id} legend={m.id} price={priceOf(m.id)} disabled={busy} onChange={(p) => setPrices((all) => ({ ...all, [m.id]: { ...all[m.id], ...p } }))} />
      ))}

      {lacks.key ? (
        <label className={styles.confirm}>
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} disabled={busy} />
          <span>
            This is my node&apos;s receipt key: <code>{node.signer}</code>
            <span className={pages.fine}>
              Compare it with the one <code>cusp-node status</code> prints. Answers signed by this key count as yours.
            </span>
          </span>
        </label>
      ) : null}

      {here ? (
        <>
          <p className={styles.lead}>{plan.length > 1 ? `Your wallet asks you to approve ${plan.length} transactions:` : "Your wallet asks you to approve:"}</p>
          <TxList rows={txs.rows?.length ? txs.rows : plan.map((p) => ({ ...describeTx(p, describe), state: "ready" }))} />
          <OwnerOnly provider={provider} mine={mine}>
            <div className={styles.actions}>
              <ActionButton busy={busy} disabled={!!problem || busy} onClick={() => void submit()}>
                {lacks.provider ? "Register" : lacks.key ? "Add this node" : lacks.stake ? "Add stake" : "Post prices"}
              </ActionButton>
              {problem && !busy ? <span className={pages.fine}>{problem}</span> : null}
            </div>
          </OwnerOnly>
        </>
      ) : (
        <p className={styles.lead}>This node runs {node.version ? `version ${node.version}` : "an older version"}, which cannot sign from here. Update it with <code>cusp-node update</code> to register in this page, or use the terminal steps below.</p>
      )}
      {note ? (
        <p className={styles.note} role="status">
          {note}
        </p>
      ) : null}

      {lacks.key ? (
        <details className={styles.terminal} open={!here}>
          <summary>From the terminal instead</summary>
          <div className={styles.block}>
            <CodeBlock code={command} label="shell" onCopy={(c) => copy(c, "Command copied")} />
            {lacks.prices.length > 1 ? <p className={pages.fine}>The command posts one price for every model you serve.</p> : null}
            <p className={pages.fine}>If the node holds the wallet&apos;s key, this registers it. If it only watches the wallet, it prints transactions to sign: paste everything it printed here within a minute.</p>
            {mine ? <PasteSigner provider={provider} command="cusp-node register" blocked={checked ? null : "Confirm the node key above."} settled={settled} onChange={onChange} /> : null}
          </div>
        </details>
      ) : null}
    </div>
  );
}

/** Signs what the CLI printed on a node that only watches the wallet. */
function PasteSigner({ provider, command, blocked, settled, onChange }: { provider: string; command: string; blocked?: string | null; settled: (o: ApiOnboarding) => boolean; onChange: (rows: TxRow[]) => void }) {
  const txs = useProviderTxs(provider, onChange);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setError(null);
    let list: Transaction[];
    try {
      list = pastedTransactions(text, provider);
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    await txs.run(list.map((tx, i) => ({ row: { title: `Transaction ${i + 1}`, does: `Printed by ${command} on your node.` }, build: async () => tx })), settled);
  }
  return (
    <OwnerOnly provider={provider} mine>
      <textarea className={styles.paste} rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the command's output" aria-label={`Output of ${command}`} spellCheck={false} disabled={txs.busy} />
      {txs.rows?.length ? <TxList rows={txs.rows} /> : null}
      <div className={styles.actions}>
        <MiniButton solid busy={txs.busy} disabled={!text.trim() || !!blocked || txs.busy} onClick={() => void submit()}>
          Sign and send
        </MiniButton>
        {error ?? (text.trim() ? blocked : null) ? <span className={pages.fine}>{error ?? blocked}</span> : null}
      </div>
    </OwnerOnly>
  );
}

/* ---------- re-price and close, for a registered provider ---------- */

export function PricesPanel({ ctx }: { ctx: ProviderCtx }) {
  const record = useQuery((a) => a.onboarding(ctx.authority), [ctx.authority], { refreshMs: 30_000, rev: ctx.live.data?.rev });
  const [open, setOpen] = useState<{ model: string; action: "price" | "close" } | null>(null);
  const o = record.source === "live" ? record.data : null;
  if (!o?.chain || o.house) return null;
  const offers = Object.entries(o.chain.offers);
  const changed = () => {
    record.reload();
    ctx.detail.reload();
  };
  const closed = o.chain.status === "suspended" || o.chain.status === "exiting";
  return (
    <section className={pages.section} id="prices">
      <Panel title={ctx.mine ? "Your prices" : "Prices"} subtitle="What this provider asks per 1M tokens. A new price applies to the next request." flush>
        {offers.length === 0 ? (
          <div style={{ padding: 16 }}>
            <Empty title="No open offer">A model without a price gets no requests. Set one in Next steps while your node is online.</Empty>
          </div>
        ) : (
          <div className={ui.tableWrap}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>Model</th>
                  <th className={ui.num}>Input</th>
                  <th className={ui.num}>Output</th>
                  <th className={ui.num}>Cached input</th>
                  <th className={ui.num}>Version</th>
                  {ctx.mine ? <th className={ui.num}>Change</th> : null}
                </tr>
              </thead>
              <tbody>
                {offers.map(([model, x]) => (
                  <tr key={model}>
                    <td>{model}</td>
                    <td className={ui.num}>{perM(Number(x.priceIn) / 1e6)}</td>
                    <td className={ui.num}>{perM(Number(x.priceOut) / 1e6)}</td>
                    <td className={ui.num}>{perM(Number(x.priceCached) / 1e6)}</td>
                    <td className={ui.num}>{x.version}</td>
                    {ctx.mine ? (
                      <td className={ui.num}>
                        <span className={styles.rowActions}>
                          <MiniButton disabled={closed} onClick={() => setOpen({ model, action: "price" })}>
                            Re-price
                          </MiniButton>
                          <MiniButton onClick={() => setOpen({ model, action: "close" })}>Close offer</MiniButton>
                        </span>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {open && ctx.mine ? (
          <div className={styles.change}>
            <ChangeOffer
              key={`${open.model}-${open.action}`}
              o={o}
              model={open.model}
              action={open.action}
              onDone={() => setOpen(null)}
              onChange={changed}
            />
          </div>
        ) : null}
        {ctx.mine ? (
          <div className={styles.change}>
            <details className={styles.terminal}>
              <summary>Sign a transaction your node printed</summary>
              <div className={styles.block}>
                <p className={pages.fine}>
                  A node that only watches your wallet prints <code>cusp-node offer</code> and <code>cusp-node stake</code> transactions for you to sign. Paste everything it printed here within a minute.
                </p>
                <PasteSigner provider={ctx.authority} command="cusp-node" settled={() => true} onChange={changed} />
              </div>
            </details>
          </div>
        ) : null}
      </Panel>
    </section>
  );
}

function ChangeOffer({ o, model, action, onDone, onChange }: { o: ApiOnboarding; model: string; action: "price" | "close"; onDone: () => void; onChange: () => void }) {
  // The offer as it was when this opened: closing it takes it out of the record.
  const [offer] = useState(o.chain!.offers[model]!);
  const [typed, setTyped] = useState<Typed>({});
  const [done, setDone] = useState(false);
  const txs = useProviderTxs(o.provider, onChange);
  const usd = (micro: string) => String(Number(micro) / 1e6);
  const price = priceWith(typed, { in: usd(offer.priceIn), out: usd(offer.priceOut), cached: usd(offer.priceCached) });
  // Context, limits and features come from the node that serves this build now.
  const served = o.nodes.filter((n) => n.registered && n.connected).flatMap((n) => n.models).find((m) => m.id === model && m.manifest_root === offer.manifestRoot);
  const spec = served ? offerOf(served, price) : null;
  const problem = action === "close" ? null : !served ? "Start the node that serves this model first: the offer carries its context length and limits." : typeof spec === "string" ? spec : null;
  const builder = new ProviderTxBuilder(o.provider);
  const plan = action === "close" ? [builder.closeOfferTx(model, offer.manifestRoot)] : spec && typeof spec !== "string" ? builder.plan({ offers: [spec] }) : [];

  async function submit() {
    const ok = await txs.send(plan, {}, (now) => (action === "close" ? !now.chain?.offers[model] : (now.chain?.offers[model]?.version ?? 0) > offer.version));
    setDone(ok);
  }
  return (
    <div className={styles.block}>
      {action === "price" ? <PriceFields legend={model} price={price} disabled={txs.busy || done} onChange={(p) => setTyped((t) => ({ ...t, ...p }))} /> : null}
      <TxList rows={txs.rows?.length ? txs.rows : plan.map((p) => ({ ...describeTx(p), state: "ready" }))} />
      <OwnerOnly provider={o.provider} mine>
        <div className={styles.actions}>
          {done ? null : (
            <ActionButton busy={txs.busy} disabled={!!problem || txs.busy} onClick={() => void submit()}>
              {action === "price" ? "Post the new price" : "Close this offer"}
            </ActionButton>
          )}
          <MiniButton onClick={onDone} disabled={txs.busy}>
            {done ? "Done" : "Cancel"}
          </MiniButton>
          {problem ? <span className={pages.fine}>{problem}</span> : null}
        </div>
      </OwnerOnly>
    </div>
  );
}
