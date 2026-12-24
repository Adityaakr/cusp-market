"use client";

/**
 * Where Privy plugs into the app (lib/cusp/privy.ts says what it is). The host holds the bridge state; the agent,
 * loaded only in the browser and only when an app ID is set, runs Privy beside the app (not around it, so loading it
 * never remounts the page) and reports back: whether it is ready, how to sign in, and the embedded wallet as a wallet
 * adapter once the user has one. With no app ID the bridge stays null and nothing of Privy is fetched.
 */
import type { WalletAdapter } from "@solana/wallet-adapter-base";
import dynamic from "next/dynamic";
import { Component, createContext, useContext, useState, type ReactNode } from "react";
import type { PrivyMethod } from "@/lib/cusp/privy";

export type PrivyBridge = {
  ready: boolean;
  /** The embedded wallet, once the user is signed in with Privy and has one. */
  adapter: WalletAdapter | null;
  /** The account's email, for the top bar. */
  label: string | null;
  login: (method: PrivyMethod) => void;
  logout: () => Promise<void>;
  /** A sign-in just finished: select the embedded wallet once it is there. */
  pendingSelect: boolean;
  clearPending: () => void;
};

// Both set at build by next.config.ts (from lib/cusp/privy.ts or the environment), so an empty ID drops the import.
const APP_ID = process.env.NEXT_PUBLIC_PRIVY_APP_ID ?? "";
const CLIENT_ID = process.env.NEXT_PUBLIC_PRIVY_CLIENT_ID ?? "";
// Browser only (ssr: false keeps Privy out of the server bundle), and only with an app ID.
const Agent = APP_ID ? dynamic(() => import("./PrivyAgent"), { ssr: false }) : null;

const Ctx = createContext<PrivyBridge | null>(null);

export function usePrivyBridge(): PrivyBridge | null {
  return useContext(Ctx);
}

export function PrivyHost({ children }: { children: ReactNode }) {
  const [bridge, setBridge] = useState<PrivyBridge | null>(null);
  return (
    <Ctx.Provider value={bridge}>
      {children}
      {Agent ? (
        <Contained onFail={() => setBridge(null)}>
          <Agent appId={APP_ID} clientId={CLIENT_ID} onChange={setBridge} />
        </Contained>
      ) : null}
    </Ctx.Provider>
  );
}

/** If Privy fails to load or start, the sheet falls back to wallets only; the rest of the app never notices. */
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
