"use client";

/**
 * Free credits: one button that claims them for the signed-in wallet, refreshes every balance on the page and
 * says plainly what happened. Used on Credits, in the Overview stepper and inline in the Playground.
 */
import { useCallback, useState } from "react";
import type { ApiFaucet } from "@/lib/cusp/api-types";
import { FAUCET_RULE, faucetMessage } from "@/lib/cusp/credits";
import { microUsdc } from "@/lib/cusp/format";
import { useApi } from "../api";
import { useToast } from "../Toast";
import { ActionButton, MiniButton } from "../ui";
import styles from "./Account.module.css";

/** Claim free credits for the signed-in wallet. Resolves to the grant, or null with `error` set to plain words. */
export function useClaimCredits() {
  const { api, session, bump } = useApi();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const claim = useCallback(async (): Promise<ApiFaucet | null> => {
    if (!session || !api.baseUrl) return null;
    setBusy(true);
    setError(null);
    try {
      const r = await api.faucet(session.token);
      toast.push({ tone: "success", title: `Added ${microUsdc(r.grantedMicro)} of free credits.` });
      bump();
      return r;
    } catch (e) {
      setError(faucetMessage(e));
      return null;
    } finally {
      setBusy(false);
    }
  }, [api, session, bump, toast]);
  return { claim, busy, error };
}

export function ClaimCredits({ label = "Get free credits", onClaimed, small }: { label?: string; onClaimed?: (r: ApiFaucet) => void; small?: boolean }) {
  const { claim, busy, error } = useClaimCredits();
  async function go() {
    const r = await claim();
    if (r) onClaimed?.(r);
  }
  return (
    <div className={styles.claim}>
      <div className={styles.claimRow}>
        {small ? (
          <MiniButton solid busy={busy} onClick={() => void go()}>
            {label}
          </MiniButton>
        ) : (
          <ActionButton busy={busy} onClick={() => void go()}>
            {label}
          </ActionButton>
        )}
        <span className={styles.claimRule}>{FAUCET_RULE}</span>
      </div>
      {error ? (
        <p className={styles.claimError} role="status">
          {error}
        </p>
      ) : null}
    </div>
  );
}
