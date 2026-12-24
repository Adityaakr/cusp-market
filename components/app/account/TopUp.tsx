"use client";

/**
 * Top up: pick an amount and a coin, the connected wallet signs one USDC transfer into the CUSP vault, the gateway
 * checks it on chain and credits the account 1:1. Shows what the wallet holds of each coin and the SOL for the fee,
 * waits for the transfer to confirm, and links it on the explorer.
 */
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useCallback, useEffect, useState } from "react";
import type { ApiDeposit, ApiDepositInfo } from "@/lib/cusp/api-types";
import { coinName } from "@/lib/cusp/credits";
import { depositTransaction, toMicro, walletBalances } from "@/lib/cusp/deposit";
import { microUsdc } from "@/lib/cusp/format";
import { useApi, useQuery } from "../api";
import { useToast } from "../Toast";
import { ActionButton, Input, MiniButton, cx } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import styles from "./TopUp.module.css";

const PRESETS = ["5", "10", "25"] as const;
const FEE_LAMPORTS = 10_000n;

type Phase = { kind: "idle" } | { kind: "signing" } | { kind: "confirming"; signature: string } | { kind: "done"; deposit: ApiDeposit } | { kind: "error"; message: string; signature?: string };

/** Plain words for what the gateway or the wallet said. */
export function depositMessage(e: unknown): string {
  const x = (e ?? {}) as { code?: string; status?: number; message?: string; name?: string };
  switch (x.code) {
    case "deposit_wrong_sender":
      return "The transfer must come from the wallet you are signed in with.";
    case "deposit_wrong_destination":
      return "The transfer did not go to the CUSP vault, so it cannot be credited.";
    case "deposit_wrong_mint":
      return "CUSP does not accept this coin. Pick one of the coins listed.";
    case "deposit_too_small":
      return "The amount is below the smallest top-up.";
    case "deposit_too_old":
      return "This transfer is more than a day old and cannot be credited.";
    case "deposit_failed":
      return "The transfer failed on chain. Nothing was moved; try again.";
    case "deposit_used":
      return "This transfer was already credited to another account.";
    case "deposits_unavailable":
      return "Top-ups are paused for a moment. Your coins are safe in your wallet; try again shortly.";
  }
  if (x.status === 401) return "Your session ended. Sign in again, then top up.";
  const m = (x.message ?? "").toLowerCase();
  if (x.name === "WalletSignTransactionError" || /reject|denied|cancel/.test(m)) return "The wallet did not sign, so nothing was sent.";
  if (/insufficient lamports|insufficient funds for fee|attempt to debit an account but found no record/.test(m)) return "Your wallet needs a little SOL to pay the network fee. Nothing was sent.";
  if (/insufficient funds|0x1\b/.test(m)) return "The wallet does not hold enough of this coin. Nothing was sent.";
  if (/blockhash not found|block height exceeded|expired/.test(m)) return "The transfer expired before it was sent. Nothing was moved; try again.";
  if (/failed to fetch|network ?error|timed? ?out/.test(m)) return "Could not reach the network. Nothing was sent; check your connection and try again.";
  const detail = (x.message ?? "").replace(/https?:\S+/g, "").trim().slice(0, 160);
  return detail ? `The top-up did not go through: ${detail}. Your coins stay in your wallet.` : "The top-up did not go through. Your coins stay in your wallet; try again.";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function TopUp({ onDone }: { onDone?: (d: ApiDeposit) => void }) {
  const { api, session, signIn, signingIn, bump } = useApi();
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const modal = useWalletModal();
  const toast = useToast();
  const info = useQuery((a) => a.depositInfo(), []);
  const [preset, setPreset] = useState<string>("5");
  const [custom, setCustom] = useState("");
  const [mint, setMint] = useState<string | null>(null);
  const [held, setHeld] = useState<{ lamports: bigint; micro: Record<string, bigint> } | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });

  const d: ApiDepositInfo | null = info.data ?? null;
  const live = api.source === "live";

  const loadHeld = useCallback(async () => {
    if (!publicKey || !d) return;
    try {
      setHeld(await walletBalances(connection, publicKey, d.mints.map((m) => m.mint)));
    } catch {
      setHeld(null);
    }
  }, [connection, publicKey, d]);

  useEffect(() => {
    void loadHeld();
  }, [loadHeld]);

  useEffect(() => {
    if (!d || mint) return;
    const withFunds = held ? d.mints.find((m) => (held.micro[m.mint] ?? 0n) > 0n) : undefined;
    setMint((withFunds ?? d.mints[0])?.mint ?? null);
  }, [d, held, mint]);

  if (!live) return <p className={styles.fine}>Top-ups need a live gateway. Connect one in Settings.</p>;
  if (info.error) return <p className={styles.fine}>Top-ups are not available on this gateway right now.</p>;
  if (!d) return <p className={styles.fine}>Loading the accepted coins…</p>;

  const chosen = d.mints.find((m) => m.mint === mint) ?? d.mints[0]!;
  const amountText = preset === "custom" ? custom : preset;
  const amount = toMicro(amountText);
  const min = BigInt(d.minMicro);
  const max = BigInt(d.maxMicro);
  const have = held?.micro[chosen.mint] ?? null;
  const problem =
    amount == null
      ? "Enter an amount in USDC, up to 6 decimals."
      : amount < min
        ? `The smallest top-up is ${microUsdc(min)}.`
        : amount > max
          ? `The largest top-up is ${microUsdc(max)}.`
          : have != null && amount > have
            ? `Your wallet holds ${microUsdc(have)} of ${coinName(chosen.name)}.`
            : held && held.lamports < FEE_LAMPORTS
              ? "Your wallet needs a little SOL to pay the network fee."
              : null;
  const busy = phase.kind === "signing" || phase.kind === "confirming";

  async function topUp() {
    if (!session || !publicKey || amount == null) return;
    setPhase({ kind: "signing" });
    let signature: string | undefined;
    try {
      const tx = await depositTransaction(connection, { wallet: publicKey, mint: chosen.mint, tokenAccount: chosen.tokenAccount, amount, decimals: chosen.decimals });
      signature = await sendTransaction(tx, connection);
      setPhase({ kind: "confirming", signature });
      for (let i = 0; i < 45; i++) {
        try {
          const r = await api.deposit(session.token, signature);
          setPhase({ kind: "done", deposit: r });
          toast.push({ tone: "success", title: `Added ${microUsdc(r.creditedMicro)} to your credits from ${coinName(r.mintName)}.` });
          bump();
          void loadHeld();
          onDone?.(r);
          return;
        } catch (e) {
          if ((e as { code?: string }).code !== "deposit_pending") throw e;
          await sleep(2000);
        }
      }
      setPhase({ kind: "error", message: "The transfer is still confirming. It is credited as soon as it lands; check back in a minute.", signature });
    } catch (e) {
      setPhase({ kind: "error", message: depositMessage(e), signature });
    }
  }

  return (
    <div className={styles.topup}>
      <fieldset className={styles.group}>
        <legend className={styles.legend}>Amount</legend>
        <div className={styles.options}>
          {PRESETS.map((p) => (
            <button key={p} type="button" className={cx(styles.option, preset === p && styles.optionOn)} aria-pressed={preset === p} onClick={() => setPreset(p)} disabled={busy}>
              {p} USDC
            </button>
          ))}
          <button type="button" className={cx(styles.option, preset === "custom" && styles.optionOn)} aria-pressed={preset === "custom"} onClick={() => setPreset("custom")} disabled={busy}>
            Custom
          </button>
        </div>
        {preset === "custom" ? <Input className={styles.custom} inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="12.50" suffix="USDC" aria-label="Custom amount" disabled={busy} /> : null}
      </fieldset>

      <fieldset className={styles.group}>
        <legend className={styles.legend}>Pay with</legend>
        <div className={styles.coins}>
          {d.mints.map((m) => (
            <button key={m.mint} type="button" className={cx(styles.coin, chosen.mint === m.mint && styles.coinOn)} aria-pressed={chosen.mint === m.mint} onClick={() => setMint(m.mint)} disabled={busy}>
              <span className={styles.coinName}>{coinName(m.name)}</span>
              <span className={styles.coinHeld}>{held ? `In your wallet: ${microUsdc(held.micro[m.mint] ?? 0n)}` : publicKey ? "Checking your wallet…" : "Connect a wallet to see your balance"}</span>
            </button>
          ))}
        </div>
        {held ? (
          <p className={styles.fine}>
            Network fee paid in SOL from your wallet ({(Number(held.lamports) / 1e9).toFixed(4)} SOL held).{" "}
            {held.lamports < FEE_LAMPORTS ? (
              <a href="https://faucet.solana.com" target="_blank" rel="noreferrer">
                Get SOL
              </a>
            ) : null}
            {have === 0n ? (
              <>
                {" "}
                {chosen.name.startsWith("Circle") ? (
                  <a href="https://faucet.circle.com" target="_blank" rel="noreferrer">
                    Get Circle USDC
                  </a>
                ) : null}
              </>
            ) : null}
          </p>
        ) : null}
      </fieldset>

      <div className={styles.go}>
        {!publicKey ? (
          <ActionButton onClick={modal.open}>Connect a wallet to top up</ActionButton>
        ) : !session ? (
          <ActionButton busy={signingIn} onClick={() => void signIn()}>
            Sign in to top up
          </ActionButton>
        ) : (
          <ActionButton busy={busy} disabled={!!problem} onClick={() => void topUp()}>
            {amount != null ? `Top up ${microUsdc(amount)}` : "Top up"}
          </ActionButton>
        )}
        <span className={styles.fine}>{problem && publicKey && session ? problem : "Your wallet signs one transfer. Credits land 1:1 once it confirms."}</span>
      </div>

      {phase.kind === "signing" ? <p className={styles.status}>Waiting for your wallet to sign…</p> : null}
      {phase.kind === "confirming" ? (
        <p className={styles.status}>
          Sent. Confirming on chain…{" "}
          <a href={`https://explorer.solana.com/tx/${phase.signature}?cluster=${d.cluster}`} target="_blank" rel="noreferrer">
            View transfer
          </a>
        </p>
      ) : null}
      {phase.kind === "done" ? (
        <p className={cx(styles.status, styles.ok)}>
          Added {microUsdc(phase.deposit.creditedMicro)} from {coinName(phase.deposit.mintName)}.{" "}
          <a href={phase.deposit.explorer} target="_blank" rel="noreferrer">
            View transfer
          </a>
          <MiniButton onClick={() => setPhase({ kind: "idle" })}>Top up again</MiniButton>
        </p>
      ) : null}
      {phase.kind === "error" ? (
        <p className={cx(styles.status, styles.bad)} role="status">
          {phase.message}
          {phase.signature ? (
            <>
              {" "}
              <a href={`https://explorer.solana.com/tx/${phase.signature}?cluster=${d.cluster}`} target="_blank" rel="noreferrer">
                View transfer
              </a>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
