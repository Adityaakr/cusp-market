"use client";

/**
 * React bindings for the CUSP gateway client: the provider, a query hook that carries each answer's source (live or
 * sample), the gateway session (sign in with a Solana wallet: challenge, signMessage, verify; an email account sends
 * its Privy access token instead), and an action runner with toasts.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type DependencyList, type ReactNode } from "react";
import { ApiError, CuspApi, type Source, type Sourced } from "@/lib/cusp/api";
import type { ApiSignin } from "@/lib/cusp/api-types";
import { readApiUrl, saveApiUrl } from "@/lib/cusp/config";
import { base58Encode } from "@/lib/cusp/crypto";
import { PRIVY_WALLET_NAME } from "@/lib/cusp/privy";
import { usePrivyBridge } from "./privy/PrivyHost";
import { useToast } from "./Toast";
import { canClaim } from "@/lib/cusp/credits";
import { walletTypeOf } from "@/lib/cusp/stats";
import { microUsdc } from "@/lib/cusp/format";
import { poll, updatedText, type PollWindow } from "@/lib/cusp/poll";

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

  const { publicKey, signMessage, wallet: selected } = useWallet();
  const privy = usePrivyBridge();
  const byEmail = selected?.adapter.name === PRIVY_WALLET_NAME;
  const wallet = publicKey?.toBase58() ?? null;
  const [session, setSession] = useState<GatewaySession | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const toast = useToast();
  // One signature on connect: a wallet that just connected to a live gateway signs in right away, once per connection.
  const tried = useRef<string | null>(null);
  useEffect(() => {
    if (!wallet) tried.current = null;
  }, [wallet]);

  useEffect(() => {
    setSession(wallet && ready ? loadSession(api, wallet) : null);
  }, [api, wallet, ready]);

  const signIn = useCallback(async (): Promise<GatewaySession | null> => {
    if (!wallet || !api.baseUrl) return null;
    if (!signMessage && !byEmail) {
      toast.push({ tone: "error", title: "This wallet cannot sign messages, so it cannot sign in to the gateway." });
      return null;
    }
    setSigningIn(true);
    try {
      let r: ApiSignin;
      if (byEmail) {
        const token = await privy?.accessToken();
        if (!token) throw new Error("Your email sign-in ended. Sign in with your email again.");
        r = await api.verifyEmail({ token, wallet });
      } else {
        const ch = await api.challenge(wallet);
        const sig = await signMessage!(new TextEncoder().encode(ch.message));
        r = await api.verify({ message: ch.message, token: ch.token, signature: base58Encode(sig), wallet: walletTypeOf(selected?.adapter.name) });
      }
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
      // The gateway no longer takes this email sign-in (signed out elsewhere): end it here too, so the next one is new.
      if (byEmail && e instanceof ApiError && e.status === 401) void privy?.logout();
      return null;
    } finally {
      setSigningIn(false);
    }
  }, [api, wallet, signMessage, toast, byEmail, privy, selected]);

  // Sign out on the gateway too, so the session token stops working everywhere, not only in this browser. The local
  // copy goes first: a gateway that cannot be reached still leaves this browser signed out.
  const signOut = useCallback(() => {
    const token = session?.token;
    // The wallet may take a moment to disconnect; it must not sign straight back in meanwhile.
    tried.current = `${api.baseUrl}|${wallet}`;
    if (wallet) window.localStorage.removeItem(sessionKey(api, wallet));
    setSession(null);
    if (token && api.baseUrl) {
      api.signout(token).catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 401) return; // already expired or signed out
        toast.push({ tone: "error", title: "Signed out here, but the gateway did not confirm. The session ends when it expires." });
      });
    }
  }, [api, wallet, session, toast]);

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

export type Query<T> = {
  data: T | undefined;
  source: Source | undefined;
  /** Why there is nothing to show. A failed refresh keeps the last answer instead, and `updatedAt` stops moving. */
  error: Error | null;
  loading: boolean;
  /** When the answer shown arrived, unix ms. */
  updatedAt: number | undefined;
  reload: () => void;
};

/** An answer about the thing itself (signed out, no such provider), not about the connection: it replaces the page. */
const settles = (e: Error) => e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;

/**
 * Run a read against the gateway; re-run when the gateway, the session or `deps` change, and with `refreshMs` keep it
 * live (lib/cusp/poll.ts). `rev` re-reads in the background when it changes. An answer for other `deps` is never shown,
 * unless `keepPrevious` says the new one continues it.
 */
export function useQuery<T>(fn: (api: CuspApi) => Promise<Sourced<T>>, deps: DependencyList, opts: { enabled?: boolean; refreshMs?: number; rev?: string; keepPrevious?: boolean } = {}): Query<T> {
  const { api, ready, version } = useApi();
  const [state, setState] = useState<Omit<Query<T>, "reload">>({ data: undefined, source: undefined, error: null, loading: true, updatedAt: undefined });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const keep = useRef(opts.keepPrevious);
  keep.current = opts.keepPrevious;
  /** Counts reads: only the newest one may write its answer. */
  const read = useRef(0);
  const enabled = opts.enabled ?? true;

  const load = useCallback(async (): Promise<boolean> => {
    const n = ++read.current;
    try {
      const r = await fnRef.current(api);
      if (n === read.current) setState({ data: r.data, source: r.source, error: null, loading: false, updatedAt: Date.now() });
      return true;
    } catch (e) {
      const error = e as Error;
      if (n === read.current) setState((s) => (s.data !== undefined && !settles(error) ? { ...s, loading: false } : { ...s, data: undefined, error, loading: false }));
      return settles(error);
    }
  }, [api]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const key = useMemo(() => ({}), [api, ...deps]);
  const shown = useRef(key);
  useEffect(() => {
    if (!ready || !enabled) return;
    const other = shown.current !== key && !keep.current;
    shown.current = key;
    setState((s) => (other ? { data: undefined, source: undefined, error: null, loading: true, updatedAt: undefined } : { ...s, loading: true }));
    void load();
    return () => void read.current++;
  }, [ready, enabled, version, key, load]);

  useEffect(() => {
    if (!ready || !enabled || !opts.refreshMs) return;
    return poll(load, opts.refreshMs, window as unknown as PollWindow);
  }, [ready, enabled, key, load, opts.refreshMs]);

  // The first `rev` belongs to the answer already on its way; every later one means something changed.
  const rev = useRef<{ key: object; rev?: string }>({ key });
  useEffect(() => {
    if (!ready || !enabled || !opts.rev) return;
    const before = rev.current;
    rev.current = { key, rev: opts.rev };
    if (before.key === key && before.rev && before.rev !== opts.rev) void load();
  }, [ready, enabled, key, load, opts.rev]);

  const reload = useCallback(() => {
    setState((s) => ({ ...s, loading: true }));
    void load();
  }, [load]);
  return { ...state, reload };
}

/** When what is on the page was last read from the gateway. */
export function Updated({ q }: { q: Pick<Query<unknown>, "updatedAt" | "source"> }) {
  const now = useNow(1000);
  const text = q.source === "live" ? updatedText(q.updatedAt, now) : null;
  return text ? <span suppressHydrationWarning>{text}</span> : null;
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
