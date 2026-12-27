"use client";

/**
 * /providers/models: every model the catalogue pins, graded for a machine the visitor describes. The data and the
 * grading are the installer's own (node/install/src/models.ts: CATALOG, machineOf, fitOf), so this page and
 * `cusp-node models catalog` give the same answer for the same machine.
 */
import { useId, useState } from "react";
import {
  CATALOG,
  catalogFor,
  contextLabel,
  ENGINES,
  enginesOf,
  machineOf,
  minNeedGiB,
  paramsLabel,
  smallestDownloadGiB,
  TIER_LABEL,
  TIERS,
  type Engine,
  type Fit,
  type ModelFit,
  type Tier,
} from "@/node/install/src/models";
import type { Accelerator } from "@/node/install/src/hardware";
import styles from "./ModelCatalogue.module.css";

const KINDS: { key: Accelerator; label: string; memLabel: string; sizes: number[]; start: number }[] = [
  { key: "apple", label: "Mac", memLabel: "Unified memory", sizes: [8, 16, 24, 36, 48, 64, 128, 192, 512], start: 24 },
  { key: "nvidia", label: "NVIDIA GPU", memLabel: "VRAM, all GPUs together", sizes: [8, 12, 16, 24, 48, 80, 160, 320, 640, 1128], start: 24 },
  { key: "cpu", label: "No GPU", memLabel: "RAM", sizes: [8, 16, 32, 64, 128], start: 16 },
];

const ENGINE_LABEL: Record<Engine, string> = { ollama: "Ollama", "llama.cpp": "llama.cpp", vllm: "vLLM", sglang: "SGLang", mlx: "MLX" };
const FIT_LABEL: Record<Fit, string> = { yes: "Fits", tight: "Tight", no: "Too big" };
const FIT_TITLE: Record<Fit, string> = {
  yes: "The pinned build and its full context fit in the memory this machine has for a model",
  tight: "The weights fit, so it serves with a shorter context and leaves the machine little room",
  no: "The weights do not fit in the memory this machine has for a model",
};
const SHORT_TIER: Record<Tier, string> = { small: "Small", desktop: "Mac or one GPU", workstation: "Workstation", datacentre: "Data centre" };

// A no-break space keeps "15.3 GB" on one line in a narrow column.
const gb = (x: number) => `${x >= 100 ? Math.round(x) : Number(x.toFixed(1))}\u00a0GB`;

function Row({ x }: { x: ModelFit }) {
  const m = x.model;
  const best = x.best;
  const needs = [m.ollama?.needs && `GGUF needs ${m.ollama.needs}`, m.vllm?.needs && `vLLM needs ${m.vllm.needs}`, m.mlx?.needs && `MLX needs ${m.mlx.needs}`].filter(Boolean) as string[];
  return (
    <tr>
      <th scope="row" className={styles.model}>
        <span className={styles.name}>{m.label}</span>
        <code className={styles.id}>{m.id}</code>
        {m.benchmarks?.length ? (
          <span className={styles.scores}>
            {m.benchmarks.map((b, i) => (
              <span key={b.name}>
                {i ? ", " : ""}
                <a href={b.source} target="_blank" rel="noreferrer">
                  {b.name} {b.score}
                </a>
              </span>
            ))}
          </span>
        ) : null}
        {m.hardware ? <span className={styles.note}>Needs {m.hardware}</span> : null}
        {needs.map((n) => (
          <span key={n} className={styles.note}>
            {n}
          </span>
        ))}
      </th>
      <td className={styles.num}>{paramsLabel(m)}</td>
      {best ? (
        <td data-fit={x.fit} title={FIT_TITLE[x.fit]}>
          <span className={styles.fit}>{FIT_LABEL[x.fit]}</span>
          <span className={styles.via}>
            {ENGINE_LABEL[best.engines[0]!]} {best.quantization}
          </span>
        </td>
      ) : (
        <td data-fit="no" title="None of its pinned builds runs on this kind of machine">
          <span className={styles.fit}>Not on this machine</span>
          <span className={styles.via}>{m.vllm && !m.ollama && !m.mlx ? "vLLM and SGLang need a Linux GPU" : m.mlx && !m.ollama && !m.vllm ? "MLX needs a Mac" : "no build for it"}</span>
        </td>
      )}
      <td className={styles.num}>{gb(best?.needGiB ?? minNeedGiB(m))}</td>
      <td className={styles.num}>{gb(best?.weightsGiB ?? smallestDownloadGiB(m))}</td>
      <td>{enginesOf(m).map((e) => ENGINE_LABEL[e]).join(", ")}</td>
      <td>{[m.tools && "Tool calls", m.reasoning && "Reasoning"].filter(Boolean).join(", ") || <span className={styles.muted}>Chat</span>}</td>
      <td className={styles.num}>{contextLabel(m.contextLength)}</td>
      <td>
        {m.bestFor?.length ? (
          <span className={styles.badges}>
            {m.bestFor.map((b) => (
              <span key={b} className={styles.badge}>
                {b}
              </span>
            ))}
          </span>
        ) : (
          <span className={styles.muted} aria-label="No badge">–</span>
        )}
      </td>
    </tr>
  );
}

export function ModelCatalogue() {
  const uid = useId();
  const [kind, setKind] = useState<Accelerator>("apple");
  const [mem, setMem] = useState("24");
  const [tier, setTier] = useState<Tier | "all">("all");
  const [engine, setEngine] = useState<Engine | "all">("all");
  const [search, setSearch] = useState("");
  const [onlyFits, setOnlyFits] = useState(false);

  const k = KINDS.find((x) => x.key === kind)!;
  const memGB = Number(mem.replace(",", "."));
  const machine = machineOf(kind, memGB > 0 ? memGB : 0);
  const graded = catalogFor(machine, { tier: tier === "all" ? undefined : tier, engine: engine === "all" ? undefined : engine, search });
  const shown = onlyFits ? graded.filter((x) => x.fit !== "no") : graded;
  const count = (f: Fit) => graded.filter((x) => x.fit === f).length;

  return (
    <div className={styles.wrap}>
      <div className={styles.checker}>
        <fieldset className={styles.group}>
          <legend>Your machine</legend>
          <div className={styles.chips}>
            {KINDS.map((x) => (
              <label key={x.key} className={styles.chip}>
                <input
                  type="radio"
                  name={`${uid}-kind`}
                  checked={x.key === kind}
                  onChange={() => {
                    setKind(x.key);
                    setMem(String(x.start));
                  }}
                />
                <span>{x.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className={styles.group}>
          <legend>{k.memLabel}</legend>
          <div className={styles.chips}>
            {k.sizes.map((s) => (
              <label key={s} className={styles.chip}>
                <input type="radio" name={`${uid}-mem`} checked={String(s) === mem} onChange={() => setMem(String(s))} />
                <span>{s} GB</span>
              </label>
            ))}
            <label className={styles.gbInput}>
              <span className="sr-only">Memory in GB</span>
              <input inputMode="decimal" autoComplete="off" value={mem} onChange={(e) => /^\d{0,4}([.,]\d?)?$/.test(e.target.value) && setMem(e.target.value)} />
              <span aria-hidden="true">GB</span>
            </label>
          </div>
        </fieldset>
        <p className={styles.summary} aria-live="polite">
          About <strong>{Math.floor(machine.modelMemoryMiB / 1024)} GB</strong> for a model
          {kind === "apple" ? " (macOS keeps the rest)" : kind === "cpu" ? " (60% of RAM; expect a slow model)" : ""}. Of {graded.length} {graded.length === 1 ? "model" : "models"}: {count("yes")} fit, {count("tight")} tight, {count("no")} not for this machine.
        </p>
      </div>

      <div className={styles.filters}>
        <label className={styles.filter}>
          <span>Size</span>
          <select value={tier} onChange={(e) => setTier(e.target.value as Tier | "all")}>
            <option value="all">All sizes</option>
            {TIERS.map((t) => (
              <option key={t} value={t}>
                {SHORT_TIER[t]}
              </option>
            ))}
          </select>
        </label>
        <label className={styles.filter}>
          <span>Engine</span>
          <select value={engine} onChange={(e) => setEngine(e.target.value as Engine | "all")}>
            <option value="all">Any engine</option>
            {ENGINES.map((e) => (
              <option key={e} value={e}>
                {ENGINE_LABEL[e]}
              </option>
            ))}
          </select>
        </label>
        <label className={`${styles.filter} ${styles.search}`}>
          <span>Search</span>
          <input type="search" value={search} placeholder="qwen, inkling, coding" onChange={(e) => setSearch(e.target.value)} />
        </label>
        <label className={styles.check}>
          <input type="checkbox" checked={onlyFits} onChange={(e) => setOnlyFits(e.target.checked)} />
          <span>Only models that fit</span>
        </label>
      </div>

      {TIERS.map((t) => {
        const rows = shown.filter((x) => x.model.tier === t);
        if (!rows.length) return null;
        return (
          <section key={t} className={styles.tier} aria-labelledby={`${uid}-${t}`}>
            <h3 id={`${uid}-${t}`} className={styles.tierTitle}>
              {TIER_LABEL[t]}
            </h3>
            <div className={styles.scroll} tabIndex={0} role="region" aria-labelledby={`${uid}-${t}`}>
              <table className={styles.table}>
                <colgroup>
                  <col className={styles.cModel} />
                  <col className={styles.cParams} />
                  <col className={styles.cFit} />
                  <col className={styles.cGb} />
                  <col className={styles.cGb} />
                  <col className={styles.cEngines} />
                  <col className={styles.cDoes} />
                  <col className={styles.cCtx} />
                  <col className={styles.cBest} />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">Model</th>
                    <th scope="col">Parameters</th>
                    <th scope="col">This machine</th>
                    <th scope="col">Needs</th>
                    <th scope="col">Download</th>
                    <th scope="col">Engines</th>
                    <th scope="col">Can do</th>
                    <th scope="col">Context</th>
                    <th scope="col">Best for</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((x) => (
                    <Row key={x.model.id} x={x} />
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
      {!shown.length ? <p className={styles.empty}>No model matches. Clear the search or pick another size.</p> : null}

      <p className={styles.foot}>
        Every row is a pinned build: the exact Hugging Face commit, file and hash the gateway accepts, so receipts name the weights that really ran. {CATALOG.length} models today. Needs is the weights plus room for the full context; Tight means the weights fit with a shorter context. Serve one with <code>cusp-node quickstart --model &lt;id&gt;</code>; on your own machine, <code>cusp-node models catalog --fits</code> prints this table for it. Any other model runs too, under your own name: <code>cusp-node models publish</code>.
      </p>
    </div>
  );
}
