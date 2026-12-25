"use client";

/**
 * One agent on chain (docs/agent-wallets.md, "On chain"): register it on the Solana Agent Registry with its own key,
 * sign its rules again after a change, hold its total budget in its own payment channel, and revoke it for good. The
 * owner's wallet signs each step; the gateway then reads the result from Solana.
 */
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { agentChainMessage, agentTransaction, keyFile, newAgentKey } from "@/lib/cusp/agent-onchain";
import type { ApiAgentOnchain, ApiAgentTx, ApiKeyRow } from "@/lib/cusp/api-types";
import { explorerUrl } from "@/lib/cusp/config";
import { coinName } from "@/lib/cusp/credits";
import type { KeyPair } from "@/lib/cusp/crypto";
import { confirmed, toMicro, walletBalances } from "@/lib/cusp/deposit";
import { addr, credits, microUsdc } from "@/lib/cusp/format";
import { useAction, useApi, useCopy, useQuery } from "../api";
import { TxList, type TxRow } from "../provider/Registration";
import { ActionButton, Field, Input, MiniButton, Select } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import styles from "./Onchain.module.css";

/** A registration that was sent but not confirmed here before the page went away: only its public key. */
const pendingKey = (prefix: string) => `cusp.agent.pending.${prefix}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usdc = (micro: string) => credits(Number(micro) / 1e6);

type Agent = Pick<ApiKeyRow, "prefix" | "name"> & { onchain?: ApiAgentOnchain | null; total_cap_micro?: string | null };

/** Has the wallet sign one of the agent's transactions, then the gateway read what landed. */
function useAgentTx(agent: Agent, onChanged: () => void) {
  const { api, session } = useApi();
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const [row, setRow] = useState<TxRow | null>(null);
  const [seen, setSeen] = useState<ApiAgentOnchain | null>(null);
  const busy = row !== null && row.state !== "confirmed" && row.state !== "failed";

  async function send(o: { title: string; does: string; kind: "registry" | "channel"; key?: KeyPair; build: (token: string) => Promise<ApiAgentTx>; landed: (x: ApiAgentOnchain) => boolean }): Promise<boolean> {
    if (!publicKey || !session) return false;
    const base = { title: o.title, does: o.does };
    let signature: string | undefined;
    try {
      setRow({ ...base, state: "preparing" });
      const t = await o.build(session.token);
      const tx = agentTransaction(t, publicKey.toBase58(), o.kind, o.key);
      setRow({ ...base, state: "wallet" });
      signature = await sendTransaction(tx as never, connection as never);
      if (o.key) window.localStorage.setItem(pendingKey(agent.prefix), o.key.address);
      setRow({ ...base, state: "pending", signature });
      await confirmed(connection as never, signature);
      // The gateway reads the chain through its own RPC, which may be a moment behind.
      const body = { ...(o.key ? { agent_key: o.key.address, signature } : {}), ...(o.kind === "channel" ? { channel: t.channel } : {}) };
      for (let i = 0; ; i++) {
        try {
          const k = await api.confirmAgentTx(session.token, agent.prefix, body);
          if (k.onchain && (o.landed(k.onchain) || i >= 8)) {
            setSeen(k.onchain);
            break;
          }
        } catch (e) {
          if (i >= 8) throw e;
        }
        await sleep(1500);
      }
      window.localStorage.removeItem(pendingKey(agent.prefix));
      setRow({ ...base, state: "confirmed", signature });
      onChanged();
      return true;
    } catch (e) {
      setRow({ ...base, state: "failed", signature, error: agentChainMessage(e) });
      return false;
    }
  }
  return { row, busy, send, seen, publicKey, connection };
}
type Tx = ReturnType<typeof useAgentTx>;

/** `setup` is the step after creating an agent: register and fund, without what ends one. */
export function Onchain({ agent, setup, onChanged }: { agent: Agent; setup?: boolean; onChanged: () => void }) {
  const { api, session } = useApi();
  const modal = useWalletModal();
  const tx = useAgentTx(agent, onChanged);
  // Kept until the owner leaves: the secret key is shown once and must not go when the registration lands.
  const [key, setKey] = useState<KeyPair | null>(null);
  // The list's own reading wins once it has one that is at least as new.
  const on = (tx.seen?.read_at ?? 0) > (agent.onchain?.read_at ?? 0) ? tx.seen : (agent.onchain ?? null);

  useEffect(() => {
    const sent = !agent.onchain && session ? window.localStorage.getItem(pendingKey(agent.prefix)) : null;
    if (!sent) return;
    api.confirmAgentTx(session!.token, agent.prefix, { agent_key: sent }).then(
      () => {
        window.localStorage.removeItem(pendingKey(agent.prefix));
        onChanged();
      },
      () => undefined,
    );
    // Once per agent: whatever was sent last time either landed or did not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.prefix, session?.token]);

  return (
    <div className={styles.pane}>
      {key && on ? <SecretKey k={key} /> : null}
      {!tx.publicKey ? (
        <div className={styles.actions}>
          <ActionButton onClick={modal.open}>Connect your wallet</ActionButton>
          <span className={styles.fine}>Your wallet signs each step on Solana.</span>
        </div>
      ) : on ? (
        <Registered agent={agent} on={on} tx={tx} setup={setup} onChanged={onChanged} />
      ) : (
        <Register agent={agent} tx={tx} agentKey={key} onKey={setKey} />
      )}
      {tx.row ? <TxList rows={[tx.row]} /> : null}
    </div>
  );
}

function Register({ agent, tx, agentKey, onKey }: { agent: Agent; tx: Tx; agentKey: KeyPair | null; onKey: (k: KeyPair) => void }) {
  const { api } = useApi();
  const [stored, setStored] = useState(false);
  return (
    <section className={styles.block} aria-label="Register on chain">
      <h4 className={styles.title}>Register on chain</h4>
      <p className={styles.text}>
        Puts {agent.name} on the Solana Agent Registry under your wallet, with a key of its own and a hash of its rules. CUSP then runs it only under rules you signed. Its name, rules, spend and receipts become public.
      </p>
      {agentKey ? (
        <>
          <SecretKey k={agentKey} />
          <label className={styles.check}>
            <input type="checkbox" checked={stored} onChange={(e) => setStored(e.target.checked)} disabled={tx.busy} />
            <span>I have stored the agent&apos;s key</span>
          </label>
          <div className={styles.actions}>
            <ActionButton
              busy={tx.busy}
              disabled={!stored}
              onClick={() => void tx.send({ title: "Register the agent", does: "Creates its registry entry, owned by your wallet. The network keeps a small SOL deposit for the record.", kind: "registry", key: agentKey, build: (t) => api.agentTx(t, agent.prefix, "register", { agent_key: agentKey.address }), landed: (x) => x.agent === agentKey.address })}
            >
              Register on chain
            </ActionButton>
          </div>
        </>
      ) : (
        <div className={styles.actions}>
          <ActionButton onClick={() => onKey(newAgentKey())}>Make the agent&apos;s key</ActionButton>
          <span className={styles.fine}>Made in this browser. CUSP never sees it.</span>
        </div>
      )}
    </section>
  );
}

function SecretKey({ k }: { k: KeyPair }) {
  const copy = useCopy();
  return (
    <div className={styles.secret}>
      <p className={styles.text}>
        Agent address <code>{k.address}</code>
      </p>
      <div className={styles.secretBox}>
        <code>{keyFile(k)}</code>
        <MiniButton solid onClick={() => void copy(keyFile(k), "Agent key copied")}>
          Copy key
        </MiniButton>
      </div>
      <p className={styles.fine}>Shown once. It is a Solana keypair file: whoever holds it can spend this agent&apos;s budget within its rules.</p>
    </div>
  );
}

function Registered({ agent, on, tx, setup, onChanged }: { agent: Agent; on: ApiAgentOnchain; tx: Tx; setup?: boolean; onChanged: () => void }) {
  const { api } = useApi();
  const revoke = () => {
    if (!window.confirm(`Revoke ${agent.name} on Solana? This cannot be undone: the agent can never spend again.`)) return;
    void tx.send({ title: "Revoke on chain", does: "Marks the registry entry revoked, for good.", kind: "registry", build: (t) => api.agentTx(t, agent.prefix, "revoke"), landed: (x) => x.state === "revoked" });
  };
  return (
    <>
      {on.state === "policy_hash_mismatch" ? (
        <section className={styles.block} aria-label="Sign the rules">
          <h4 className={styles.title}>Sign the new rules</h4>
          <p className={styles.text}>The rules changed since you signed them on Solana, so CUSP refuses this agent&apos;s requests until you sign the new ones.</p>
          <div className={styles.actions}>
            <ActionButton busy={tx.busy} onClick={() => void tx.send({ title: "Sign the rules", does: "Writes the hash of the current rules to the registry entry.", kind: "registry", build: (t) => api.agentTx(t, agent.prefix, "policy"), landed: (x) => x.state === "active" })}>
              Sign the new rules
            </ActionButton>
          </div>
        </section>
      ) : null}
      <Budget agent={agent} on={on} tx={tx} onChanged={onChanged} />
      {on.state === "revoked" || setup ? null : (
        <section className={styles.block} aria-label="Revoke on chain">
          <h4 className={styles.title}>Revoke on chain</h4>
          <p className={styles.text}>Tells everyone this agent is finished. CUSP refuses it from then on, whatever its key here says.</p>
          <div className={styles.actions}>
            <MiniButton danger disabled={tx.busy} onClick={revoke}>
              Revoke on chain
            </MiniButton>
          </div>
        </section>
      )}
    </>
  );
}

/** The chain's hard cap: a channel only this agent's key signs for, which can never pay out more than it holds. */
function Budget({ agent, on, tx, onChanged }: { agent: Agent; on: ApiAgentOnchain; tx: Tx; onChanged: () => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  const info = useQuery((a) => a.depositInfo(), []);
  const [amount, setAmount] = useState(() => (agent.total_cap_micro ? String(Number(agent.total_cap_micro) / 1e6) : "5"));
  const [mint, setMint] = useState<string | null>(null);
  const [held, setHeld] = useState<Record<string, bigint> | null>(null);
  const channel = on.channel?.status === "open" ? on.channel : null;
  const mints = info.data?.mints ?? [];
  const { publicKey, connection } = tx;

  useEffect(() => {
    if (!publicKey || !info.data) return;
    walletBalances(connection as never, publicKey as never, info.data.mints.map((m) => m.mint)).then((b) => setHeld(b.micro), () => setHeld(null));
  }, [publicKey, connection, info.data, tx.row?.state]);

  // More for an open channel must be the coin it was opened with.
  const coin = channel?.mint ?? mint ?? mints.find((m) => (held?.[m.mint] ?? 0n) > 0n)?.mint ?? mints[0]?.mint;
  const micro = toMicro(amount);
  const have = coin && held ? (held[coin] ?? 0n) : null;
  const problem = micro === null ? "An amount in USDC, such as 5" : have !== null && micro > have ? `Your wallet holds ${microUsdc(have)}` : null;

  async function close() {
    if (!channel || !window.confirm(`Close this budget? What ${agent.name} spent is settled and the rest returns to your wallet.`)) return;
    const r = await run("close", () => api.closeChannel(session!.token, channel.address).catch((e) => Promise.reject(new Error(agentChainMessage(e)))), (x) => (x.closed ? "Budget closed: the rest is back in your wallet" : (x.detail ?? "This channel has to be closed from your wallet")));
    if (r) onChanged();
  }

  if (on.state === "revoked" && !channel) return null;
  return (
    <section className={styles.block} aria-label="Budget on chain">
      <h4 className={styles.title}>Budget on chain</h4>
      {channel ? (
        <p className={styles.text}>
          Total budget held on chain: <b>{usdc(channel.deposit_micro)}</b> in channel{" "}
          <a href={explorerUrl("address", channel.address)} target="_blank" rel="noreferrer">
            {addr(channel.address)}
          </a>
          . Spent from it: {usdc(channel.spent_micro)}. Left: {usdc(channel.left_micro)}.
        </p>
      ) : null}
      <p className={styles.fine}>
        Solana enforces this total: the channel cannot pay out more than it holds. CUSP enforces the finer rules on every request, per day, per request, model and tier. {channel ? "" : "Only this agent's key can spend it, and you can take back what is left at any time."}
      </p>
      {on.state === "revoked" ? null : (
        <div className={styles.fund}>
          <Field label={channel ? "Add" : "Amount"} htmlFor={`fund-${agent.prefix}`} hint={problem ?? undefined}>
            <Input id={`fund-${agent.prefix}`} inputMode="decimal" autoComplete="off" suffix="USDC" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={!!problem} disabled={tx.busy} />
          </Field>
          {!channel && mints.length > 1 ? (
            <Field label="Coin" htmlFor={`coin-${agent.prefix}`}>
              <Select id={`coin-${agent.prefix}`} value={coin} onChange={(e) => setMint(e.target.value)} disabled={tx.busy}>
                {mints.map((m) => (
                  <option key={m.mint} value={m.mint}>
                    {coinName(m.name)}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <ActionButton
            busy={tx.busy}
            disabled={!!problem || !coin}
            onClick={() => {
              const before = BigInt(channel?.deposit_micro ?? "0");
              void tx.send({ title: channel ? "Add to the budget" : "Fund the budget", does: `Moves ${microUsdc(micro)} from your wallet into the agent's own channel.`, kind: "channel", build: (t) => api.agentTx(t, agent.prefix, "fund", { amount_micro: String(micro), mint: coin }), landed: (x) => BigInt(x.channel?.deposit_micro ?? "0") >= before + micro! });
            }}
          >
            {channel ? "Add to the budget" : "Fund the budget"}
          </ActionButton>
        </div>
      )}
      {channel ? (
        <div className={styles.actions}>
          <MiniButton busy={pending === "close"} disabled={tx.busy} onClick={() => void close()}>
            Close and take back the rest
          </MiniButton>
        </div>
      ) : null}
    </section>
  );
}

/** Where to see a registered agent: its registry entry, its channel and its public page. */
export function OnchainLinks({ on }: { on: ApiAgentOnchain }) {
  return (
    <p className={styles.links}>
      <a href={explorerUrl("address", on.agent)} target="_blank" rel="noreferrer">
        Registry entry
      </a>
      {on.channel ? (
        <a href={explorerUrl("address", on.channel.address)} target="_blank" rel="noreferrer">
          Budget channel
        </a>
      ) : null}
      <Link href={`/app/agents/${on.agent}`}>Public page</Link>
      {on.channel?.status === "open" ? (
        <span>
          Total budget held on chain: {usdc(on.channel.deposit_micro)} in channel {addr(on.channel.address)}
        </span>
      ) : null}
    </p>
  );
}
