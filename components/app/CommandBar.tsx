"use client";

/**
 * Cmd-K: say what you want in plain language. The parser (lib/cusp/intent.ts) is local and deterministic; the bar
 * always prints how it read the request before anything happens, and a routed request shows the exact `provider`
 * object it will send. Anything it cannot place can go to a model as a prompt in the playground.
 */
import { AnimatePresence, motion } from "motion/react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import * as fx from "@/lib/cusp/fixtures";
import { parseIntent, providerObject, type Intent } from "@/lib/cusp/intent";
import { useQuery } from "./api";
import { cx } from "./ui";
import styles from "./CommandBar.module.css";

const EVENT = "cusp:command-bar";

export function openCommandBar() {
  window.dispatchEvent(new CustomEvent(EVENT));
}

const EXAMPLES = [
  "route Qwen3 8B under $0.2",
  "fastest audited gpt-oss",
  "show my last receipts",
  "why did my node fail admission",
  "what does audited prove",
  "connect a node",
];

type Item = { key: string; title: string; sub: string; href: string };

export function CommandBar() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const models = useQuery((api) => api.models(), [], { enabled: open });
  const refs = useMemo(() => (models.data ?? fx.models).map((m) => ({ id: m.id, name: m.name })), [models.data]);
  const intent: Intent = useMemo(() => parseIntent(text, refs), [text, refs]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === "Escape") setOpen(false);
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(EVENT, onOpen);
    };
  }, []);

  useEffect(() => {
    if (open) {
      setText("");
      setSel(0);
      setTimeout(() => input.current?.focus(), 30);
    }
  }, [open]);

  const items: Item[] = useMemo(() => {
    const out: Item[] = [];
    if (intent.kind !== "none") out.push({ key: "intent", title: intent.read, sub: intent.href, href: intent.href });
    if (text.trim().length > 3) out.push({ key: "ask", title: `Ask a model: “${text.trim().slice(0, 80)}”`, sub: "Opens the playground with this as the prompt", href: `/app/playground?prompt=${encodeURIComponent(text.trim())}` });
    if (!text.trim()) for (const ex of EXAMPLES) {
      const i = parseIntent(ex, refs);
      if (i.kind !== "none") out.push({ key: ex, title: ex, sub: i.read, href: i.href });
    }
    return out;
  }, [intent, text, refs]);

  useEffect(() => setSel(0), [text]);

  const go = (it: Item | undefined) => {
    if (!it) return;
    setOpen(false);
    router.push(it.href);
  };

  const provider = intent.kind === "route" ? providerObject(intent) : null;

  return (
    <AnimatePresence>
      {open ? (
        <motion.div className={styles.overlay} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setOpen(false)}>
          <motion.div
            className={styles.panel}
            role="dialog"
            aria-modal="true"
            aria-label="Command bar"
            initial={{ opacity: 0, y: -12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0.1 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.inputRow}>
              <span className={styles.prompt} aria-hidden="true">
                [ ask ]
              </span>
              <input
                ref={input}
                className={styles.input}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Route Qwen3 8B under $0.2, show my receipts, connect a node…"
                aria-label="What do you want to do?"
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSel((s) => Math.min(items.length - 1, s + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSel((s) => Math.max(0, s - 1));
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    go(items[sel]);
                  }
                }}
              />
              <kbd className={styles.kbd}>esc</kbd>
            </div>

            {provider ? (
              <div className={styles.preview}>
                <span className={styles.previewLabel}>Request it will send</span>
                <pre className={styles.code}>{JSON.stringify({ model: intent.kind === "route" ? intent.model : undefined, provider }, null, 2)}</pre>
              </div>
            ) : null}

            <ul className={styles.list} role="listbox" aria-label="Suggestions">
              {items.length === 0 ? <li className={styles.none}>{intent.read}</li> : null}
              {items.map((it, i) => (
                <li key={it.key} role="option" aria-selected={i === sel}>
                  <button type="button" className={cx(styles.item, i === sel && styles.itemOn)} onMouseEnter={() => setSel(i)} onClick={() => go(it)}>
                    <span className={styles.itemTitle}>{it.title}</span>
                    <span className={styles.itemSub}>{it.sub}</span>
                  </button>
                </li>
              ))}
            </ul>
            <p className={styles.foot}>
              <span>
                <kbd className={styles.kbd}>↑</kbd> <kbd className={styles.kbd}>↓</kbd> to choose, <kbd className={styles.kbd}>↵</kbd> to go
              </span>
              <span>Read in this browser; nothing is sent until you run it.</span>
            </p>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
