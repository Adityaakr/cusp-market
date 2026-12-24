"use client";

/**
 * "Let your agent set it up" (one line for the provider's coding agent), then "Connect your first node": the hardware picker (lib/cusp/hardware.ts, the installer's rules) with the install
 * command, then linking the wallet and starting the node, as one numbered flow.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import { useCopy } from "../api";
import { ActionButton, CodeBlock, Panel } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import { AgentSetup } from "./AgentSetup";
import { HardwarePicker } from "./HardwarePicker";
import { ProviderLookup } from "./useProvider";
import pages from "../pages.module.css";

export function ConnectNode({ reason }: { reason: "no-wallet" | "not-registered" }) {
  const copy = useCopy();
  const modal = useWalletModal();
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58();
  return (
    <>
      <section className={pages.section}>
        <AgentSetup />
      </section>

      <section className={pages.section}>
        <Panel title="Connect your first node" subtitle="Serve open models from your own machine and earn your posted price for every request. Your node dials out to CUSP, so you open no ports.">
          <HardwarePicker
            wallet={wallet}
            then={[
              {
                title: "Link your wallet",
                body: (
                  <>
                    <p>The wallet that stakes and receives earnings is your provider authority. Linking by address keeps its key off the node.</p>
                    <CodeBlock code={`cusp-node login --pubkey ${wallet ?? "<your wallet address>"}`} label="shell" onCopy={(c) => copy(c, "Login command copied")} />
                  </>
                ),
              },
              {
                title: "Choose models and start serving",
                body: (
                  <>
                    <p>init maps your engine&apos;s models to the catalogue; start connects. Admission checks run on first connect.</p>
                    <CodeBlock code={"cusp-node init\ncusp-node start\ncusp-node checks   # admission results and what to fix"} label="shell" onCopy={(c) => copy(c, "Commands copied")} />
                  </>
                ),
              },
            ]}
          />
        </Panel>
      </section>

      <section className={pages.section}>
        <Panel title="Already set up?" subtitle={reason === "not-registered" ? "This wallet is not a provider on the gateway yet. It appears once your node has registered or served." : "Sign in with your provider wallet to see your nodes, checks and earnings."}>
          <div className={pages.row}>
            {reason === "no-wallet" ? <ActionButton onClick={modal.open}>Sign in</ActionButton> : null}
            <ProviderLookup />
          </div>
        </Panel>
      </section>
    </>
  );
}
