"use client";

/**
 * "Connect your first node": does this machine qualify (lib/cusp/hardware.ts, the installer's rules), beside the
 * one-command setup: install, link the wallet, choose models and start serving.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import { useEffect, useMemo, useState } from "react";
import { NODE_INSTALL } from "@/lib/cusp/config";
import { MACHINE_PRESETS, guessMachine, qualify } from "@/lib/cusp/hardware";
import { useCopy } from "../api";
import { ActionButton, CodeBlock, Field, Panel, Select, cx } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import { ProviderLookup } from "./useProvider";
import pages from "../pages.module.css";
import styles from "./Provider.module.css";

function useGuess(): string | null {
  const [g, setG] = useState<string | null>(null);
  useEffect(() => {
    try {
      const c = document.createElement("canvas");
      const gl = c.getContext("webgl") as WebGLRenderingContext | null;
      const ext = gl?.getExtension("WEBGL_debug_renderer_info");
      const renderer = gl && ext ? (gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) as string) : null;
      setG(guessMachine({ renderer, platform: navigator.platform }));
    } catch {
      setG(null);
    }
  }, []);
  return g;
}

export function HardwareCheck() {
  const guess = useGuess();
  const [key, setKey] = useState<string>("");
  useEffect(() => {
    if (!key && guess) setKey(guess);
  }, [guess, key]);
  const preset = MACHINE_PRESETS.find((p) => p.key === key);
  const q = useMemo(() => (preset ? qualify(preset.machine) : null), [preset]);
  return (
    <div className={styles.check}>
      <Field label="Your machine" htmlFor="hw" hint={guess && key === guess ? "Preselected from what this browser can see; browsers cannot read GPU memory, so check it." : "Pick the closest match."}>
        <Select id="hw" value={key} onChange={(e) => setKey(e.target.value)}>
          <option value="" disabled>
            Choose…
          </option>
          {MACHINE_PRESETS.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
        </Select>
      </Field>
      {q ? (
        <div className={cx(styles.verdict, q.qualifies ? styles.verdictYes : styles.verdictNo)} role="status">
          <b>{q.qualifies ? "Yes, it qualifies" : "No, not yet"}</b>
          <span>{q.why}</span>
          {q.fits.length ? (
            <ul className={styles.fits}>
              {q.fits.map((f) => (
                <li key={f.id}>
                  {f.label} <span>· {f.engine === "vllm" ? "vLLM" : "Ollama"}, {f.quantization}, needs {f.needGb} GB</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ConnectNode({ reason }: { reason: "no-wallet" | "not-registered" }) {
  const copy = useCopy();
  const modal = useWalletModal();
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58();
  return (
    <>
      <section className={pages.section}>
        <Panel title="Connect your first node" subtitle="Serve open models from your own machine and earn your posted price for every request. Your node dials out to CUSP, so you open no ports.">
          <div className={styles.connect}>
            <div className={styles.connectCol}>
              <p className={styles.kicker}>Does my machine qualify?</p>
              <HardwareCheck />
            </div>
            <div className={styles.connectCol}>
              <p className={styles.kicker}>One-command setup</p>
              <ol className={styles.steps}>
                <li>
                  <b>Install.</b> No sudo; it installs into ~/.cusp, checks the download against its checksum, picks a model that fits and starts quickstart.
                  <CodeBlock code={NODE_INSTALL} label="shell" onCopy={(c) => copy(c, "Install command copied")} />
                </li>
                <li>
                  <b>Link your wallet.</b> The wallet that stakes and receives earnings is your provider authority.
                  <CodeBlock code={`cusp-node login --pubkey ${wallet ?? "<your wallet address>"}`} label="shell" onCopy={(c) => copy(c, "Login command copied")} />
                </li>
                <li>
                  <b>Choose models and start serving.</b> init maps your engine&apos;s models to the catalogue; start connects. Admission checks run on first connect.
                  <CodeBlock code={"cusp-node init\ncusp-node start\ncusp-node checks   # admission results and what to fix"} label="shell" onCopy={(c) => copy(c, "Commands copied")} />
                </li>
              </ol>
            </div>
          </div>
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
