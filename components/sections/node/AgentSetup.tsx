"use client";

/**
 * "Let your agent set it up" in the Run a node section: the one line a provider gives their coding agent, the way each
 * agent takes it, and what the agent will and will not do. Data shared with the provider console (lib/cusp/agent-setup.ts).
 */
import { useState, type KeyboardEvent } from "react";
import { AGENT_PROMPT, AGENT_WAYS, AGENT_WILL, AGENT_WONT, PROVIDER_GUIDE_URL, type AgentId } from "@/lib/cusp/agent-setup";
import styles from "./AgentSetup.module.css";

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={styles.copy}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1600);
        });
      }}
    >
      {done ? "Copied" : "Copy"}
    </button>
  );
}

function Code({ code, label }: { code: string; label: string }) {
  return (
    <div className={styles.codeBox}>
      <div className={styles.codeBar}>
        <span>{label}</span>
        <Copy text={code} />
      </div>
      <pre className={styles.code}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function Glyph({ id }: { id: AgentId }) {
  return (
    <svg viewBox="0 0 24 24" className={styles.glyph} aria-hidden="true" focusable="false">
      <path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" d={id === "codex" ? "m5 8 4 4-4 4M12 16h7" : "M4 6h16M4 12h10M4 18h7"} />
    </svg>
  );
}

export function AgentSetup() {
  const [agent, setAgent] = useState<AgentId>("claude");
  const way = AGENT_WAYS.find((w) => w.id === agent)!;
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const i = AGENT_WAYS.findIndex((w) => w.id === agent);
    const next = AGENT_WAYS[(i + (e.key === "ArrowRight" ? 1 : AGENT_WAYS.length - 1)) % AGENT_WAYS.length]!;
    setAgent(next.id);
    (e.currentTarget.querySelector(`[data-agent="${next.id}"]`) as HTMLButtonElement | null)?.focus();
    e.preventDefault();
  };

  return (
    <div className={styles.card} id="agent-setup">
      <div className={styles.head}>
        <p className={styles.eyebrow}>[ let your agent set it up ]</p>
        <h3 className="t-title-24">One line to your coding agent</h3>
        <p className={`t-body-15 ${styles.lede}`}>It reads the setup guide and runs every step. It asks you before anything that installs, downloads or costs money.</p>
      </div>

      <Code code={AGENT_PROMPT} label="Prompt" />

      <div className={styles.tabs} role="tablist" aria-label="Coding agent" onKeyDown={onKey}>
        {AGENT_WAYS.map((w) => (
          <button
            key={w.id}
            type="button"
            role="tab"
            data-agent={w.id}
            id={`site-agent-tab-${w.id}`}
            aria-selected={w.id === agent}
            aria-controls="site-agent-panel"
            tabIndex={w.id === agent ? 0 : -1}
            className={styles.tab}
            onClick={() => setAgent(w.id)}
          >
            {w.logo ? <span className={styles.mark} style={{ ["--logo" as string]: `url(${w.logo})` }} aria-hidden="true" /> : <Glyph id={w.id} />}
            {w.name}
          </button>
        ))}
      </div>

      <div className={styles.steps} role="tabpanel" id="site-agent-panel" aria-labelledby={`site-agent-tab-${agent}`}>
        {way.steps.map((s) => (
          <div key={s.text} className={styles.step}>
            <p className={styles.small}>{s.text}</p>
            {s.code ? <Code code={s.code} label={s.label ?? "shell"} /> : null}
          </div>
        ))}
      </div>

      <div className={styles.split}>
        <div>
          <p className={styles.listTitle}>Your agent will</p>
          <ul className={styles.list}>
            {AGENT_WILL.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
        <div>
          <p className={styles.listTitle}>It never</p>
          <ul className={styles.list}>
            {AGENT_WONT.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      </div>

      <p className={styles.small}>
        The guide is plain text written for agents: <a className={styles.link} href={PROVIDER_GUIDE_URL}>cusp.fi/cusp-agents/providers.md</a>
      </p>
    </div>
  );
}
