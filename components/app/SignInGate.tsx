"use client";

import type { ReactNode } from "react";
import { useSigner } from "./cusp";
import { ActionButton, Empty } from "./ui";
import { useWalletModal } from "./wallet/WalletButton";

/**
 * Renders children once the user is signed in (an email account or a Solana wallet), or a prompt to sign in.
 * Gate on the action, not the page: wrap the part that needs a signer.
 */
export function SignInGate({ title, children, body }: { title: string; body: ReactNode; children: ReactNode }) {
  const signer = useSigner();
  const modal = useWalletModal();
  if (signer) return <>{children}</>;
  return (
    <Empty title={title} action={<ActionButton onClick={modal.open}>Sign in</ActionButton>}>
      {body}
    </Empty>
  );
}
