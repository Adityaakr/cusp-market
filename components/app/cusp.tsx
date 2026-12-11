"use client";

/**
 * React bindings for the CUSP client: the provider, data hooks, the connected
 * wallet as a CuspSigner, a ticking clock, and an action runner with toasts.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DependencyList,
  type ReactNode,
} from "react";
import { createCuspClient, LocalCuspClient, type CuspClient, type CuspSigner } from "@/lib/cusp";
import { base58Encode } from "@/lib/cusp/crypto";
import { useToast } from "./Toast";

type Ctx = { client: CuspClient | null; version: number };

const CuspContext = createContext<Ctx>({ client: null, version: 0 });

export function CuspProvider({ children }: { children: ReactNode }) {
  const [client, setClient] = useState<CuspClient | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let off: (() => void) | undefined;
    let dead = false;
    createCuspClient().then((c) => {
      if (dead) {
        (c as { dispose?: () => void }).dispose?.();
        return;
      }
      setClient(c);
      if (process.env.NODE_ENV === "development") (window as unknown as { __cusp?: CuspClient }).__cusp = c;
      off = c.subscribe(() => setVersion((v) => v + 1));
    });
    return () => {
      dead = true;
      off?.();
    };
  }, []);
  // Chain mode: the connected wallet pays for the permissionless keeper cranks.
  const signer = useSigner();
  useEffect(() => {
    (client as { setKeeper?: (s: CuspSigner | null) => void } | null)?.setKeeper?.(signer);
  }, [client, signer]);
  const value = useMemo(() => ({ client, version }), [client, version]);
  return <CuspContext.Provider value={value}>{children}</CuspContext.Provider>;
}

export function useCusp() {
  return useContext(CuspContext);
}

/** The local client when running in local mode (dev controls, clock). */
export function useLocalClient(): LocalCuspClient | null {
  const { client } = useCusp();
  return client instanceof LocalCuspClient ? client : null;
}

export type Query<T> = { data: T | undefined; error: Error | null; loading: boolean };

/** Run a read against the client and re-run it whenever the market changes. */
export function useCuspQuery<T>(fn: (c: CuspClient) => Promise<T>, deps: DependencyList): Query<T> {
  const { client, version } = useCusp();
  const [state, setState] = useState<Query<T>>({ data: undefined, error: null, loading: true });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    if (!client) return;
    let live = true;
    fnRef
      .current(client)
      .then((data) => live && setState({ data, error: null, loading: false }))
      .catch((error: Error) => live && setState((s) => ({ data: s.data, error, loading: false })));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, version, ...deps]);
  return state;
}

/** Current time on the market's clock (local mode can be fast-forwarded). */
export function useNow(intervalMs = 1000): number {
  const { client } = useCusp();
  const read = useCallback(() => (client ? client.now() : Date.now()), [client]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(read());
    const t = setInterval(() => setNow(read()), intervalMs);
    return () => clearInterval(t);
  }, [read, intervalMs]);
  return now;
}

/** The connected wallet as a CuspSigner, or null. */
export function useSigner(): CuspSigner | null {
  const { publicKey, signMessage, signTransaction, signAllTransactions } = useWallet();
  return useMemo(() => {
    if (!publicKey) return null;
    const wallet = signTransaction && signAllTransactions ? { signTransaction, signAllTransactions } : undefined;
    return { publicKey: publicKey.toBase58(), signMessage: signMessage ?? undefined, wallet };
  }, [publicKey, signMessage, signTransaction, signAllTransactions]);
}

/** Sign bytes with the wallet if it can, returning base58, else undefined. */
export async function trySign(signer: CuspSigner, message: Uint8Array): Promise<string | undefined> {
  if (!signer.signMessage) return undefined;
  return base58Encode(await signer.signMessage(message));
}

/**
 * Run a write with a pending flag and a toast. Returns the result, or
 * undefined when it failed (the error is shown as a toast).
 */
export function useAction() {
  const toast = useToast();
  const [pending, setPending] = useState<string | null>(null);
  const run = useCallback(
    async <T,>(key: string, fn: () => Promise<{ value: T; signature: string }>, success?: string | ((v: T) => string)) => {
      setPending(key);
      try {
        const res = await fn();
        if (success) {
          toast.push({
            tone: "success",
            title: typeof success === "function" ? success(res.value) : success,
            detail: res.signature,
          });
        }
        return res.value;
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
