"use client";

/**
 * The provider console before there is a node: what running one means in four figures, a sign-in row for people who
 * already have a node, then the setup, either by hand (the hardware picker with the install command, linking the wallet
 * and starting the node, as one numbered flow) or by the provider's coding agent.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import { useState } from "react";
import { useCopy } from "../api";
import { ActionButton, CodeBlock, MiniLink, Panel, Segmented, Stat, StatGrid } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import { AgentSetup } from "./AgentSetup";
import { HardwarePicker } from "./HardwarePicker";
import { ProviderLookup } from "./useProvider";
import pages from "../pages.module.css";
import styles from "./ConnectNode.module.css";

type Way = "command" | "agent";

export function ConnectNode({ reason }: { reason: "no-wallet" | "not-registered" }) {
  const copy = useCopy();
  const modal = useWalletModal();
  const { publicKey } = useWallet();
  const [way, setWay] = useState<Way>("command");
  const wallet = publicKey?.toBase58();
  return (
    <>
      <section className={pages.section}>
        <StatGrid cols={4}>
          <Stat label="You receive" value="100%" hint="Of the price you post. Buyers pay the fee." />
          <Stat label="Open ports" value="0" hint="Your node dials out to CUSP" />
          <Stat label="Minimum stake" value="10 USDC" hint="Only when you want buyers’ traffic" />
          <Stat label="Probation" value="7 days" hint="And 1,000 requests from 5 buyers" />
        </StatGrid>
      </section>

      <section className={pages.section}>
        <Panel>
          <div className={styles.signIn}>
            <div className={styles.signInText}>
              <h2>Already run a node?</h2>
              <p>
                {reason === "not-registered"
                  ? "This wallet is not a provider on the gateway yet. It appears once your node connects. After cusp-node login, a running node moves here within seconds; one older than 0.1.4 needs cusp-node update first."
                  : "Sign in with your provider wallet to see your nodes, checks and earnings, or look one up by address."}
              </p>
            </div>
            <div className={styles.signInActions}>
              {reason === "no-wallet" ? <ActionButton onClick={modal.open}>Sign in</ActionButton> : null}
              <div className={styles.lookup}>
                <ProviderLookup />
              </div>
            </div>
          </div>
        </Panel>
      </section>

      <section className={styles.setup} aria-labelledby="setup-title">
        <div className={styles.setupHead}>
          <h2 id="setup-title">Set up a node</h2>
          <div className={styles.setupTools}>
            <Segmented<Way>
              label="How to set up"
              value={way}
              onChange={setWay}
              options={[
                { value: "command", label: "One command" },
                { value: "agent", label: "Your coding agent" },
              ]}
            />
            <MiniLink href="/providers#earn">What it earns</MiniLink>
          </div>
        </div>

        {way === "agent" ? (
          <AgentSetup />
        ) : (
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
                      <p>Your model is not in the catalogue? Serve it under your own name, however slowly it runs. This loads it, times a real answer and adds it to your node.</p>
                      <CodeBlock code="cusp-node models publish <file, or its name in Ollama or LM Studio>" label="shell" onCopy={(c) => copy(c, "Command copied")} />
                    </>
                  ),
                },
              ]}
            />
          </Panel>
        )}
      </section>
    </>
  );
}
