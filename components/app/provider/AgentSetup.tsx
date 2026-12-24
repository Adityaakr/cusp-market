"use client";

/**
 * "Let your agent set it up": one line for the provider's own coding agent (Claude Code, Codex, Cursor, Gemini CLI or
 * any other), above the manual steps. The agent follows https://cusp.fi/cusp-agents/providers.md (public/cusp-agents/providers.md; /provider.md is the same text).
 */
import { useState, type KeyboardEvent } from "react";
import { AGENT_PROMPT, AGENT_WAYS, AGENT_WILL, AGENT_WONT, PROVIDER_GUIDE_URL, type AgentId } from "@/lib/cusp/agent-setup";
import { useCopy } from "../api";
import { CodeBlock, Panel, cx } from "../ui";
import styles from "./AgentSetup.module.css";

function Glyph({ id }: { id: AgentId }) {
  // Codex and "any agent": a plain terminal glyph, not a brand mark.
  return (
    <svg viewBox="0 0 24 24" className={styles.glyph} aria-hidden="true" focusable="false">
      {id === "codex" ? (
        <path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" d="m5 8 4 4-4 4M12 16h7" />
      ) : (
        <path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h10M4 18h7" />
      )}
    </svg>
  );
}

export function AgentSetup() {
  const copy = useCopy();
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
    <Panel
      title="Let your agent set it up"
      subtitle="Give your coding agent one line. It reads the setup guide and runs every step, and asks you before anything that installs, downloads or costs money."
    >
      <div className={styles.stack}>
        <CodeBlock code={AGENT_PROMPT} label="Prompt" onCopy={(c) => copy(c, "Prompt copied")} />

        <div className={styles.tabs} role="tablist" aria-label="Coding agent" onKeyDown={onKey}>
          {AGENT_WAYS.map((w) => (
            <button
              key={w.id}
              type="button"
              role="tab"
              data-agent={w.id}
              id={`agent-tab-${w.id}`}
              aria-selected={w.id === agent}
              aria-controls="agent-panel"
              tabIndex={w.id === agent ? 0 : -1}
              className={cx(styles.tab, w.id === agent && styles.tabActive)}
              onClick={() => setAgent(w.id)}
            >
              {w.logo ? <span className={styles.mark} style={{ ["--logo" as string]: `url(${w.logo})` }} aria-hidden="true" /> : <Glyph id={w.id} />}
              {w.name}
            </button>
          ))}
        </div>

        <div className={styles.steps} role="tabpanel" id="agent-panel" aria-labelledby={`agent-tab-${agent}`}>
          {way.steps.map((s) => (
            <div key={s.text} className={styles.step}>
              <p className={styles.stepText}>{s.text}</p>
              {s.code ? <CodeBlock code={s.code} label={s.label} onCopy={(c) => copy(c, "Copied")} /> : null}
            </div>
          ))}
        </div>

        <div className={styles.split}>
          <div>
            <h3 className={styles.listTitle}>Your agent will</h3>
            <ul className={styles.list}>
              {AGENT_WILL.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className={styles.listTitle}>It never</h3>
            <ul className={styles.list}>
              {AGENT_WONT.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
        </div>

        <p className={styles.foot}>
          The guide is plain text for agents: <a href={PROVIDER_GUIDE_URL}>cusp.fi/cusp-agents/providers.md</a>. Prefer to do it yourself? The manual steps are below.
        </p>
      </div>
    </Panel>
  );
}
