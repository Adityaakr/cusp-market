"use client";

/** The model picker, on the playground and on every code sample: a button showing the model, and a searchable list with
 *  its id, price, context and providers. */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { ApiModel } from "@/lib/cusp/api-types";
import { perM, speedWords } from "@/lib/cusp/format";
import { ModelLabel } from "@/components/ui/MakerLogo";
import styles from "./ModelPicker.module.css";

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ");

function ctxLabel(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}K` : String(n);
}

/** `field`: an outlined form field as wide as its cell, the price under the name. */
export function ModelPicker({ models, value, onChange, field = false }: { models: ApiModel[] | null; value: string; onChange: (id: string) => void; field?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const current = models?.find((m) => m.id === value) ?? null;

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    const all = [...(models ?? [])].sort((a, b) => Number(b.cusp.endpoints > 0) - Number(a.cusp.endpoints > 0) || Number(!!a.cusp.community) - Number(!!b.cusp.community));
    return s ? all.filter((m) => `${m.name} ${m.id} ${m.owned_by}`.toLowerCase().includes(s)) : all;
  }, [models, q]);

  useEffect(() => {
    if (!open) return;
    setHi(Math.max(0, list.findIndex((m) => m.id === value)));
    search.current?.focus();
    const close = (e: MouseEvent) => wrap.current && !wrap.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function pick(id: string) {
    onChange(id);
    setOpen(false);
    setQ("");
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") return setOpen(false);
    if (e.key === "ArrowDown") (e.preventDefault(), setHi((h) => Math.min(list.length - 1, h + 1)));
    if (e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(0, h - 1)));
    if (e.key === "Enter" && list[hi]) (e.preventDefault(), pick(list[hi]!.id));
  }

  return (
    <div className={styles.picker} data-field={field || undefined} ref={wrap}>
      <button type="button" className={styles.pickerButton} disabled={!models} onClick={() => setOpen((v) => !v)} aria-haspopup="listbox" aria-expanded={open} aria-label={`Model: ${current?.name ?? value}`}>
        <span className={styles.pickerName}>{current && !current.cusp.auto ? <ModelLabel id={current.id} author={current.owned_by}>{current.name}</ModelLabel> : (current?.name ?? (value || (models ? "Choose a model" : "Loading models…")))}</span>
        {current ? <span className={styles.pickerMeta}>{current.cusp.auto ? "Best live model for each request" : current.cusp.endpoints ? `${perM(current.cusp.pricing.prompt)} in, ${perM(current.cusp.pricing.completion)} out per 1M` : "No provider online"}</span> : null}
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? (
        <div className={styles.pickerPop} onKeyDown={onKey}>
          <input ref={search} className={styles.pickerSearch} placeholder="Search models" value={q} onChange={(e) => (setQ(e.target.value), setHi(0))} aria-label="Search models" />
          <ul className={styles.pickerList} role="listbox" aria-label="Models">
            {list.length === 0 ? <li className={styles.pickerEmpty}>No model matches “{q}”.</li> : null}
            {list.map((m, i) => (
              <li
                key={m.id}
                role="option"
                aria-selected={m.id === value}
                className={cx(styles.pickerItem, i === hi && styles.pickerItemHi, !m.cusp.endpoints && styles.pickerItemOff)}
                onMouseEnter={() => setHi(i)}
                onClick={() => pick(m.id)}
              >
                <span className={styles.pickerItemTop}>
                  {m.cusp.auto ? <b>{m.name}</b> : <ModelLabel id={m.id} author={m.owned_by}><b>{m.name}</b></ModelLabel>}
                  <span className={styles.pickerItemPrice}>{m.cusp.auto ? "price of the model picked" : m.cusp.endpoints ? `${perM(m.cusp.pricing.prompt)} / ${perM(m.cusp.pricing.completion)}` : "offline"}</span>
                </span>
                <span className={styles.pickerItemSub}>
                  {m.id}<span className={styles.rule} aria-hidden="true" />{ctxLabel(m.context_length)} context, {m.cusp.community ? `published by ${m.cusp.creator?.handle ?? m.owned_by}${m.cusp.speed ? `, ${speedWords(m.cusp.speed)}` : ""}` : `${m.cusp.endpoints} ${m.cusp.endpoints === 1 ? "provider" : "providers"}`}
                </span>
              </li>
            ))}
          </ul>
          <p className={styles.pickerFoot}>Prices are USDC per 1M tokens, input / output, from the cheapest provider online.</p>
        </div>
      ) : null}
    </div>
  );
}
