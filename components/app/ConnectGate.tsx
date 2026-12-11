"use client";

import type { ReactNode } from "react";
import { useSigner } from "./cusp";
import { ActionButton, Empty } from "./ui";
import { useWalletModal } from "./wallet/WalletButton";

/** Renders children with a connected wallet, or a prompt to connect. */
export function ConnectGate({ title, children, body }: { title: string; body: ReactNode; children: ReactNode }) {
  const signer = useSigner();
  const modal = useWalletModal();
  if (signer) return <>{children}</>;
  return (
    <Empty title={title} action={<ActionButton onClick={modal.open}>Connect wallet</ActionButton>}>
      {body}
    </Empty>
  );
}
