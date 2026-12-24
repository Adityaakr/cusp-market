"use client";

/**
 * Which provider the console shows. With sample data: the sample provider. Live: `?provider=` when given (anyone can
 * look at a provider's public record), otherwise the connected wallet, which is the provider authority once the node
 * ran `cusp-node login` with it. The gateway answering 404 for that authority means it has not registered or served yet.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ApiError } from "@/lib/cusp/api";
import type { ApiProviderDetail, ApiProviderLive } from "@/lib/cusp/api-types";
import * as fx from "@/lib/cusp/fixtures";
import { useApi, useQuery, type Query } from "../api";
import { ActionButton, Empty, ErrorNote, Input, MiniButton, MiniLink, Skeleton } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import pages from "../pages.module.css";

export interface ProviderCtx {
  authority: string;
  /** The connected wallet is this provider's authority. */
  mine: boolean;
  detail: Query<ApiProviderDetail>;
  live: Query<ApiProviderLive | null>;
}

/** How often a provider's pages ask what changed. The heavier reads follow `rev`, with a slow timer behind them. */
export const LIVE_MS = 5_000;
export const BACKSTOP_MS = 60_000;

export function useLive(authority: string | null): Query<ApiProviderLive | null> {
  return useQuery((a) => a.live(authority ?? ""), [authority], { enabled: !!authority, refreshMs: LIVE_MS });
}

export function useProviderAuthority(): { authority: string | null; mine: boolean; viaParam: boolean } {
  const { api } = useApi();
  const params = useSearchParams();
  const { publicKey } = useWallet();
  const param = params.get("provider");
  const wallet = publicKey?.toBase58() ?? null;
  if (api.source === "sample") return { authority: param ?? fx.SAMPLE_PROVIDER, mine: !param, viaParam: !!param };
  if (param) return { authority: param, mine: param === wallet, viaParam: true };
  return { authority: wallet, mine: !!wallet, viaParam: false };
}

/** Look a provider up by authority, from the console. */
export function ProviderLookup() {
  const router = useRouter();
  const [v, setV] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const a = v.trim();
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) router.push(`?provider=${a}`);
  };
  return (
    <form className={pages.row} onSubmit={submit}>
      <Input placeholder="Provider authority (base58)" value={v} onChange={(e) => setV(e.target.value)} aria-label="Provider authority" spellCheck={false} />
      <MiniButton type="submit">View</MiniButton>
    </form>
  );
}

/**
 * Resolves the provider and renders `children` with it; otherwise `none` (no wallet, or a wallet that is not a
 * provider yet), loading and error states.
 */
export function ProviderFrame({ children, none }: { children: (ctx: ProviderCtx) => ReactNode; none: (reason: "no-wallet" | "not-registered", authority: string | null) => ReactNode }) {
  const { authority, mine } = useProviderAuthority();
  const live = useLive(authority);
  const rev = live.data?.rev;
  // Not known to the gateway yet: ask often, so the page opens by itself when the node connects.
  const [missing, setMissing] = useState(false);
  const detail = useQuery((a) => a.provider(authority ?? ""), [authority], { enabled: !!authority, rev, refreshMs: missing || (live.source && !live.data) ? LIVE_MS * 2 : BACKSTOP_MS });
  const gone = detail.error instanceof ApiError && detail.error.status === 404;
  useEffect(() => setMissing(gone), [gone]);
  if (!authority) return <>{none("no-wallet", null)}</>;
  if (detail.error) {
    if (detail.error instanceof ApiError && detail.error.status === 404) return <>{none("not-registered", authority)}</>;
    return <ErrorNote error={detail.error} onRetry={detail.reload} />;
  }
  if (!detail.data) {
    return (
      <div className={pages.stack}>
        <Skeleton h={96} />
        <Skeleton h={220} />
      </div>
    );
  }
  return <>{children({ authority, mine, detail, live })}</>;
}

/** The none state for the Nodes and Earnings pages: point at the Activity page's onboarding. */
export function NotAProvider({ reason, authority }: { reason: "no-wallet" | "not-registered"; authority: string | null }) {
  const modal = useWalletModal();
  return reason === "no-wallet" ? (
    <Empty title="Sign in with your provider wallet" action={<ActionButton onClick={modal.open}>Sign in</ActionButton>}>
      The console shows the provider whose authority is the connected wallet. You can also look one up by address.
      <div style={{ marginTop: 12 }}>
        <ProviderLookup />
      </div>
    </Empty>
  ) : (
    <Empty title="No provider at this address yet" action={<MiniLink href="/app/provider" solid>Connect your first node</MiniLink>}>
      The gateway has no provider with authority <code>{authority}</code>. It appears once your node has registered or connected.
      <br />
      Already ran <code>cusp-node login</code> for this wallet? A node that connected before that keeps announcing its old wallet until it restarts. Run <code>cusp-node restart</code>.
    </Empty>
  );
}
