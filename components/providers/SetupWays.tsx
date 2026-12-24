/**
 * The three ways to set up a node, side by side: one command, your coding agent, or the app. The prompt and the list
 * of agents are lib/cusp/agent-setup.ts; the command is the one the app and the docs give.
 */
import Link from "next/link";
import { AGENT_PROMPT, AGENT_WAYS } from "@/lib/cusp/agent-setup";
import { NODE_INSTALL } from "@/lib/cusp/config";
import { Copy } from "./Copy";
import styles from "./SetupWays.module.css";

function Arrow() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3 8h9.5M8.5 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function SetupWays() {
  const agents = AGENT_WAYS.filter((a) => a.id !== "other");
  return (
    <ul className={styles.ways}>
      <li className={styles.way}>
        <h3 className={styles.title}>Run one command</h3>
        <p className={styles.body}>It finds a model you already have or offers one that fits, then connects. It installs into your home folder and needs no sudo.</p>
        <Copy label="macOS, Linux or WSL" text={NODE_INSTALL} />
        <p className={styles.after}>The installer checks the release’s signature before it runs anything.</p>
        <Link href="/docs/run-a-node" className={styles.link}>
          Read the guide <Arrow />
        </Link>
      </li>
      <li className={styles.way}>
        <h3 className={styles.title}>Let your agent do it</h3>
        <p className={styles.body}>Paste one line. It follows our guide and asks you before anything that installs, downloads or costs money. It never asks for a key.</p>
        <Copy label="Prompt" text={AGENT_PROMPT} />
        <p className={styles.after}>
          <span className="sr-only">Works in </span>
          {agents.map((a) => a.name).join(", ")} and any agent with a terminal.
        </p>
        <Link href="/agents#providers" className={styles.link}>
          See what it runs <Arrow />
        </Link>
      </li>
      <li className={styles.way}>
        <h3 className={styles.title}>Start in the app</h3>
        <p className={styles.body}>Pick your hardware, see which models fit and get the exact command. Your checks, traffic and earnings show up in the same place.</p>
        <dl className={styles.app}>
          <div>
            <dt>Activity</dt>
            <dd>requests, errors, routing</dd>
          </div>
          <div>
            <dt>Nodes</dt>
            <dd>checks, and what to fix</dd>
          </div>
          <div>
            <dt>Earnings</dt>
            <dd>credited, settled, to settle</dd>
          </div>
        </dl>
        <Link href="/app/provider" className={styles.link}>
          Open the provider console <Arrow />
        </Link>
      </li>
    </ul>
  );
}
