"use client";

/**
 * React bindings for the CUSP gateway client: the provider, a query hook that carries each answer's source (live or
 * sample), the gateway session (sign in with a Solana wallet: challenge, signMessage, verify), and an action runner
 * with toasts.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type DependencyList, type ReactNode } from "react";
import { ApiError, CuspApi, type Source, type Sourced } from "@/lib/cusp/api";
import type { ApiSignin } from "@/lib/cusp/api-types";
import { readApiUrl, saveApiUrl } from "@/lib/cusp/config";
import { base58Encode } from "@/lib/cusp/crypto";
import { useToast } from "./Toast";
import { canClaim } from "@/lib/cusp/credits";
import { microUsdc } from "@/lib/cusp/format";

export interface GatewaySession {
  account: string;
  token: string;
  expiresAt: number;
}

type Ctx = {
  api: CuspApi;
  /** Set once the browser's saved choice is read; before that, pages show their loading state. */
  ready: boolean;
  setGateway: (url: string | null) => void;
  /** Bumped after writes so queries refetch. */
  version: number;
  bump: () => void;
  session: GatewaySession | null;
  signIn: () => Promise<GatewaySession | null>;
  signOut: () => void;
  signingIn: boolean;
};

const ApiContext = createContext<Ctx | null>(null);

const sessionKey = (api: CuspApi, wallet: string) => `cusp.session.${api.baseUrl ?? "sample"}.${wallet}`;

function loadSession(api: CuspApi, wallet: string): GatewaySession | null {
  try {
    const s = JSON.parse(window.localStorage.getItem(sessionKey(api, wallet)) ?? "null") as Partial<GatewaySession> | null;
    const ok = !!s && typeof s === "object" && s.account === wallet && typeof s.token === "string" && s.token.length > 0 && typeof s.expiresAt === "number" && Number.isFinite(s.expiresAt);
    return ok && s.expiresAt! * 1000 > Date.now() + 60_000 ? (s as GatewaySession) : null;
  } catch {
    return null;
  }
}

export function ApiProvider({ children }: { children: ReactNode }) {
  const [url, setUrl] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setUrl(readApiUrl());
    setReady(true);
  }, []);
  const api = useMemo(() => new CuspApi(url), [url]);
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const setGateway = useCallback((next: string | null) => {
    saveApiUrl(next);
    setUrl(readApiUrl());
    setVersion((v) => v + 1);
  }, []);

  const { publicKey, signMessage } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  const [session, setSession] = useState<GatewaySession | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const toast = useToast();

  useEffect(() => {
    setSession(wallet && ready ? loadSession(api, wallet) : null);
  }, [api, wallet, ready]);

  const signIn = useCallback(async (): Promise<GatewaySession | null> => {
    if (!wallet || !api.baseUrl) return null;
    if (!signMessage) {
      toast.push({ tone: "error", title: "This wallet cannot sign messages, so it cannot sign in to the gateway." });
      return null;
    }
    setSigningIn(true);
    try {
      const ch = await api.challenge(wallet);
      const sig = await signMessage(new TextEncoder().encode(ch.message));
      const r: ApiSignin = await api.verify({ message: ch.message, token: ch.token, signature: base58Encode(sig) });
      const s: GatewaySession = { account: r.account, token: r.session, expiresAt: r.expiresAt };
      window.localStorage.setItem(sessionKey(api, wallet), JSON.stringify(s));
      // A new user should never meet an empty balance: an account that signs in with less than the faucet's floor
      // claims its free credits right away. If the gateway says no, Credits and the Playground offer it again.
      if (canClaim(r.balance)) {
        try {
          const f = await api.faucet(r.session);
          toast.push({ tone: "success", title: `Signed in. Added ${microUsdc(f.grantedMicro)} of free credits to get you started.` });
        } catch {
          /* rate limited or off: the claim buttons say why */
        }
      }
      setSession(s);
      setVersion((v) => v + 1);
      return s;
    } catch (e) {
      toast.push({ tone: "error", title: e instanceof Error ? e.message : "Sign-in failed" });
      return null;
    } finally {
      setSigningIn(false);
    }
  }, [api, wallet, signMessage, toast]);

  // Sign out on the gateway too, so the session token stops working everywhere, not only in this browser. The local
  // copy goes first: a gateway that cannot be reached still leaves this browser signed out.
  const signOut = useCallback(() => {
    const token = session?.token;
    if (wallet) window.localStorage.removeItem(sessionKey(api, wallet));
    setSession(null);
    if (token && api.baseUrl) {
      api.signout(token).catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 401) return; // already expired or signed out
        toast.push({ tone: "error", title: "Signed out here, but the gateway did not confirm. The session ends when it expires." });
      });
    }
  }, [api, wallet, session, toast]);

  // One signature on connect: a wallet that just connected to a live gateway signs in right away.
  const tried = useRef<string | null>(null);
  // Guards: a saved session is checked with the gateway once, and restoring from storage stops after a few tries, so
  // no combination of wallet events and storage can loop.
  const checked = useRef<string | null>(null);
  const restores = useRef<Record<string, number>>({});
  // A session saved in this browser is used as is: a refresh, a reopened tab or the wallet reconnecting on load must
  // not ask for a new signature. This reads storage directly because the effect that loads the session into state
  // runs in the same commit and its update is not visible here yet.
  useEffect(() => {
    if (!ready || !wallet || !api.baseUrl || session || signingIn) return;
    const rk = `${api.baseUrl}|${wallet}`;
    const saved = (restores.current[rk] ?? 0) < 3 ? loadSession(api, wallet) : null;
    if (saved) {
      restores.current[rk] = (restores.current[rk] ?? 0) + 1;
      setSession(saved);
      if (checked.current !== saved.token) {
        checked.current = saved.token;
        // A session the gateway no longer accepts (signed out elsewhere, revoked) is dropped, and one sign-in follows.
        api.account(saved.token).catch((e: unknown) => {
          if (e instanceof ApiError && e.status === 401) {
            window.localStorage.removeItem(sessionKey(api, wallet));
            setSession((cur) => (cur?.token === saved.token ? null : cur));
          }
        });
      }
      return;
    }
    const k = `${api.baseUrl}|${wallet}`;
    if (tried.current === k) return;
    tried.current = k;
    void signIn();
  }, [ready, wallet, api, session, signingIn, signIn]);

  const value = useMemo<Ctx>(() => ({ api, ready, setGateway, version, bump, session, signIn, signOut, signingIn }), [api, ready, setGateway, version, bump, session, signIn, signOut, signingIn]);
  return <ApiContext.Provider value={value}>{children}</ApiContext.Provider>;
}

export function useApi(): Ctx {
  const c = useContext(ApiContext);
  if (!c) throw new Error("useApi outside ApiProvider");
  return c;
}

export type Query<T> = { data: T | undefined; source: Source | undefined; error: Error | null; loading: boolean; reload: () => void };

/** Run a read against the gateway; re-run when the gateway, the session or `deps` change. */
export function useQuery<T>(fn: (api: CuspApi) => Promise<Sourced<T>>, deps: DependencyList, opts: { enabled?: boolean; refreshMs?: number } = {}): Query<T> {
  const { api, ready, version } = useApi();
  const [state, setState] = useState<Omit<Query<T>, "reload">>({ data: undefined, source: undefined, error: null, loading: true });
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const enabled = opts.enabled ?? true;
  useEffect(() => {
    if (!ready || !enabled) return;
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    fnRef
      .current(api)
      .then((r) => live && setState({ data: r.data, source: r.source, error: null, loading: false }))
      .catch((error: Error) => live && setState((s) => ({ ...s, error, loading: false })));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, ready, version, tick, enabled, ...deps]);
  useEffect(() => {
    if (!opts.refreshMs) return;
    const t = setInterval(() => setTick((n) => n + 1), opts.refreshMs);
    return () => clearInterval(t);
  }, [opts.refreshMs]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { ...state, reload };
}

/** Run a write with a pending key and a toast; returns undefined when it failed (the error is toasted). */
export function useAction() {
  const toast = useToast();
  const [pending, setPending] = useState<string | null>(null);
  const run = useCallback(
    async <T,>(key: string, fn: () => Promise<T>, success?: string | ((v: T) => string)) => {
      setPending(key);
      try {
        const v = await fn();
        if (success) toast.push({ tone: "success", title: typeof success === "function" ? success(v) : success });
        return v;
      } catch (e) {
        toast.push({ tone: "error", title: e instanceof Error ? e.message : "Something went wrong" });
        return undefined;
      } finally {
        setPending(null);
      }
    },
    [toast],
  );
  return { run, pending };
}

/** Current time, ticking. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** Copy text with a toast. */
export function useCopy() {
  const toast = useToast();
  return useCallback(
    (text: string, what = "Copied") => {
      void navigator.clipboard?.writeText(text);
      toast.push({ tone: "info", title: what });
    },
    [toast],
  );
}
