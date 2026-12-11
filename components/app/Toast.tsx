"use client";

/** Transaction toasts, bottom-right, in the template's card style. */
import { AnimatePresence, motion } from "motion/react";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { addr } from "@/lib/cusp/format";
import { springAppear } from "@/lib/tokens";
import styles from "./Toast.module.css";

type Toast = { id: number; tone: "success" | "error" | "info"; title: string; detail?: string };
type ToastApi = { push: (t: Omit<Toast, "id">) => void };

const ToastContext = createContext<ToastApi>({ push: () => {} });

export function useToast() {
  return useContext(ToastContext);
}

let nextId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);
  const push = useCallback(
    (t: Omit<Toast, "id">) => {
      const id = nextId++;
      setToasts((ts) => [...ts.slice(-3), { ...t, id }]);
      setTimeout(() => dismiss(id), t.tone === "error" ? 7000 : 4500);
    },
    [dismiss],
  );
  const api = useMemo(() => ({ push }), [push]);
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className={styles.stack} aria-live="polite">
        <AnimatePresence initial={false}>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              layout
              className={`${styles.toast} ${styles[t.tone]}`}
              initial={{ opacity: 0, y: 20, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, x: 40 }}
              transition={springAppear}
              role={t.tone === "error" ? "alert" : "status"}
            >
              <span className={styles.dot} aria-hidden="true" />
              <span className={styles.body}>
                <span className={styles.title}>{t.title}</span>
                {t.detail ? <span className={`${styles.detail} t-mono`}>tx {addr(t.detail, 6)}</span> : null}
              </span>
              <button type="button" className={styles.close} onClick={() => dismiss(t.id)} aria-label="Dismiss">
                ×
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}
