"use client";

/**
 * Where Privy plugs into the app (lib/cusp/privy.ts says what it is). The agent, loaded only in the browser and only
 * when it is needed (someone picks email, or this browser's account is an email one), runs Privy beside the app, not
 * around it, so loading it never remounts the page. It reports back through the bridge: whether it is ready, how to
 * sign in, and the embedded wallet as a wallet adapter once the user has one.
 */
import type { WalletAdapter } from "@solana/wallet-adapter-base";
import dynamic from "next/dynamic";
import { Component, createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { PRIVY_WALLET_NAME } from "@/lib/cusp/privy";

export type PrivyBridge = {
  ready: boolean;
  /** The embedded wallet, once the user is signed in with Privy and has one. */
  adapter: WalletAdapter | null;
  /** The account's email, for the top bar. */
  label: string | null;
  login: () => void;
  logout: () => Promise<void>;
  /** Privy's token for the signed-in user, which the gateway checks. Null when signed out. */
  accessToken: () => Promise<string | null>;
  /** A sign-in just finished: select the embedded wallet once it is there. */
  pendingSelect: boolean;
  clearPending: () => void;
};

/** The saved wallet name (AppProviders' localStorageKey), as the wallet adapter writes it. */
export const WALLET_NAME_KEY = "cusp.wallet.name";

// Both set at build by next.config.ts (from lib/cusp/privy.ts or the environment), so an empty ID drops the import.
const APP_ID = process.env.NEXT_PUBLIC_PRIVY_APP_ID ?? "";
const CLIENT_ID = process.env.NEXT_PUBLIC_PRIVY_CLIENT_ID ?? "";
// Browser only (ssr: false keeps Privy out of the server bundle), and only with an app ID.
const Agent = APP_ID ? dynamic(() => import("./PrivyAgent"), { ssr: false }) : null;

/** Privy usually loads in a second or two; past this the dialog says it did not. */
const LOAD_MS = 20_000;

const Ctx = createContext<PrivyBridge | null>(null);
const EmailCtx = createContext<{ state: "off" | "idle" | "loading" | "slow"; start: () => void }>({ state: "off", start: () => {} });

export function usePrivyBridge(): PrivyBridge | null {
  return useContext(Ctx);
}

/** Email sign-in as the dialog sees it: `off` when it is not set up or broke, `slow` when it did not load; `start` opens it. */
export function useEmailSignIn() {
  return useContext(EmailCtx);
}

export function PrivyHost({ children }: { children: ReactNode }) {
  const [bridge, setBridge] = useState<PrivyBridge | null>(null);
  const [wanted, setWanted] = useState(false);
  const [asked, setAsked] = useState(false);
  const [slow, setSlow] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(WALLET_NAME_KEY) === JSON.stringify(PRIVY_WALLET_NAME)) setWanted(true);
    } catch {
      // Storage blocked: nothing saved to bring back.
    }
  }, []);

  // Someone picked email before Privy had loaded: open it as soon as it is ready.
  const ready = !!bridge?.ready;
  const login = bridge?.login;
  useEffect(() => {
    if (!asked || !ready || !login) return;
    setAsked(false);
    login();
  }, [asked, ready, login]);

  useEffect(() => {
    if (!asked) return;
    const t = setTimeout(() => {
      setAsked(false);
      setSlow(true);
    }, LOAD_MS);
    return () => clearTimeout(t);
  }, [asked]);

  const start = useCallback(() => {
    setWanted(true);
    setSlow(false);
    setAsked(true);
  }, []);
  const state = !Agent || failed ? "off" : asked ? "loading" : slow ? "slow" : "idle";
  const email = useMemo(() => ({ state, start }) as const, [state, start]);
  const onFail = useCallback(() => {
    setFailed(true);
    setBridge(null);
  }, []);

  return (
    <Ctx.Provider value={bridge}>
      <EmailCtx.Provider value={email}>{children}</EmailCtx.Provider>
      {Agent && wanted ? (
        <Contained onFail={onFail}>
          <Agent appId={APP_ID} clientId={CLIENT_ID} onChange={setBridge} />
        </Contained>
      ) : null}
    </Ctx.Provider>
  );
}

/** If Privy fails to load or start, the dialog drops the email option; the rest of the app never notices. */
class Contained extends Component<{ children: ReactNode; onFail: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: unknown) {
    console.warn("Sign-in with email is unavailable:", e);
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}
