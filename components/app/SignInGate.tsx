"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import type { ReactNode } from "react";
import { useApi } from "./api";
import { ActionButton, Empty } from "./ui";
import { useWalletModal } from "./wallet/WalletButton";

/**
 * Renders children once the browser holds a gateway session (wallet connected, sign-in message signed), or a prompt
 * for the missing step. With sample data there is no gateway to sign in to, so children render on sample data.
 * Gate on the part that needs an account, not the whole page.
 */
export function SignInGate({ title, children, body }: { title: string; body: ReactNode; children: ReactNode }) {
  const { api, session, signIn, signingIn } = useApi();
  const { publicKey } = useWallet();
  const modal = useWalletModal();
  if (api.source === "sample" || session) return <>{children}</>;
  if (!publicKey) {
    return (
      <Empty title={title} action={<ActionButton onClick={modal.open}>Sign in</ActionButton>}>
        {body}
      </Empty>
    );
  }
  return (
    <Empty title="Sign in to the gateway" action={<ActionButton busy={signingIn} onClick={() => void signIn()}>Sign the sign-in message</ActionButton>}>
      Your wallet signs one plain-text message so the gateway knows this account is yours. It is not a transaction and moves no money. New accounts get starter credits while the daily allowance lasts.
    </Empty>
  );
}
