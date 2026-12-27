"use client";

/**
 * /providers/models: every model the catalogue pins, graded for a machine the visitor describes. The data and the
 * grading are the installer's own (node/install/src/models.ts: CATALOG, machineOf, phoneOf, fitOf), so this page and
 * `cusp-node models catalog` give the same answer for the same machine. A phone visitor is recognised from the
 * browser (user agent, navigator.deviceMemory) and shown what a phone like theirs can serve. Speeds and earnings come
 * from the gateway's measurements when it has them (GET /v1/provider-insights), else they are estimates, said so.
 */
import { useEffect, useId, useState } from "react";
import { DEFAULT_PRICE, earningsPerDay, phoneOf } from "@/node/install/src/models";
import { speedFor, type Insight } from "@/node/install/src/catalog-cmd";
import { apiBase } from "@/lib/site";
import { MakerLogo } from "@/components/ui/MakerLogo";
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

type Kind = Accelerator | "phone";
const KINDS: { key: Kind; label: string; memLabel: string; sizes: number[]; start: number }[] = [
  { key: "apple", label: "Mac", memLabel: "Unified memory", sizes: [8, 16, 24, 36, 48, 64, 128, 192, 512], start: 24 },
  { key: "nvidia", label: "NVIDIA GPU", memLabel: "VRAM, all GPUs together", sizes: [8, 12, 16, 24, 48, 80, 160, 320, 640, 1128], start: 24 },
  { key: "cpu", label: "No GPU", memLabel: "RAM", sizes: [8, 16, 32, 64, 128], start: 16 },
  { key: "phone", label: "Android phone", memLabel: "Phone RAM", sizes: [6, 8, 12, 16], start: 8 },
];

/** What the browser says about the device: a phone, its OS, and a RAM guess (Chrome rounds deviceMemory down, max 8). */
interface Detected {
  os: "android" | "ios";
  ramGB: number;
  /** True when the RAM is the browser's figure, false when it is a guess. */
  known: boolean;
}
function detectPhone(): Detected | null {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPod/.test(ua) || (/iPad|Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const android = /Android/.test(ua) && /Mobile/.test(ua);
  if (!ios && !android) return null;
  const dm = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  // Chrome reports 4 for a 6 GB phone and 8 for 8 GB and up; Safari reports nothing, so a WebGPU-capable iPhone is
  // taken as an 8 GB one and an older one as 6 GB. Either way the visitor can pick the real size.
  if (dm) return { os: android ? "android" : "ios", ramGB: dm >= 8 ? 8 : 6, known: true };
  return { os: android ? "android" : "ios", ramGB: "gpu" in navigator ? 8 : 6, known: false };
}

const ENGINE_LABEL: Record<Engine, string> = { ollama: "Ollama", "llama.cpp": "llama.cpp", vllm: "vLLM", sglang: "SGLang", mlx: "MLX" };
const FIT_LABEL: Record<Fit, string> = { yes: "Fits", tight: "Tight", no: "Too big" };
const FIT_TITLE: Record<Fit, string> = {
  yes: "The pinned build and its full context fit in the memory this machine has for a model",
  tight: "The weights fit, so it serves with a shorter context and leaves the machine little room",
  no: "The weights do not fit in the memory this machine has for a model",
};
const SHORT_TIER: Record<Tier, string> = { phone: "Phone", small: "Small", desktop: "Mac or one GPU", workstation: "Workstation", datacentre: "Data centre" };

// A no-break space keeps "15.3 GB" on one line in a narrow column.
const gb = (x: number) => `${x >= 100 ? Math.round(x) : Number(x.toFixed(1))}\u00a0GB`;

interface Speed {
  tps: number;
  source: "measured" | "estimate";
  nodes: number;
  why: string | null;
  /** USDC a day from the last 7 days' paid demand; null with none. Undefined until the gateway has answered. */
  earn?: number | null;
}

function Row({ x, speed }: { x: ModelFit; speed: Speed | null }) {
  const m = x.model;
  const best = x.best;
  const needs = [m.ollama?.needs && `GGUF needs ${m.ollama.needs}`, m.vllm?.needs && `vLLM needs ${m.vllm.needs}`, m.mlx?.needs && `MLX needs ${m.mlx.needs}`].filter(Boolean) as string[];
  return (
    <tr>
      <th scope="row" className={styles.model}>
        <span className={styles.nameRow}>
          <MakerLogo id={m.id} size={20} />
          <span className={styles.name}>{m.label}</span>
        </span>
        <code className={styles.id}>{m.id}</code>
        {m.benchmarks?.length ? (
          <span className={styles.scores}>
            {m.benchmarks.map((b, i) => (
              <span key={b.name}>
                {i ? ", " : ""}
                <a href={b.source} target="_blank" rel="noreferrer">
                  {b.name} {b.score}
                  {b.byMaker ? " (maker's figure)" : ""}
                </a>
              </span>
            ))}
          </span>
        ) : null}
        {m.caution ? <span className={styles.note}>{m.caution}</span> : null}
        {m.hardware ? <span className={styles.note}>Needs {m.hardware}</span> : null}
        {m.licenceNote ? (
          <span className={styles.note}>
            Licence: {m.licenceNote.text}{" "}
            <a href={m.licenceNote.url} target="_blank" rel="noreferrer">
              Read it
            </a>
          </span>
        ) : null}
        {needs.map((n) => (
          <span key={n} className={styles.note}>
            {n}
          </span>
        ))}
      </th>
      <td className={styles.num}>{paramsLabel(m)}</td>
      {x.refused ? (
        <td data-fit="no" title="A phone is offered phone models only">
          <span className={styles.fit}>Not on a phone</span>
          <span className={styles.via}>{x.refused}</span>
        </td>
      ) : best ? (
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
      <td className={styles.num} title={speed?.why ?? (speed ? "Estimated from this machine's memory bandwidth and the weights read per token" : undefined)}>
        {speed ? (
          <>
            <span>{speed.tps}</span>
            <span className={styles.via}>{speed.source === "measured" ? `measured on ${speed.nodes} ${speed.nodes === 1 ? "node" : "nodes"}` : "estimated"}</span>
            {speed.earn === undefined ? null : speed.earn !== null ? (
              <span className={styles.via} title="An estimate from the last 7 days of paid demand for this model, shared with the nodes serving it now, at the providers' median price">
                {speed.earn < 0.005 ? "under $0.01" : `~$${speed.earn.toFixed(2)}`}/day, estimated from the last 7 days
              </span>
            ) : (
              <span className={styles.via}>no paid demand yet</span>
            )}
          </>
        ) : (
          <span className={styles.muted}>–</span>
        )}
      </td>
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
  const [kind, setKind] = useState<Kind>("apple");
  const [mem, setMem] = useState("24");
  const [detected, setDetected] = useState<Detected | null>(null);
  const [insights, setInsights] = useState<Insight[] | null>(null);
  useEffect(() => {
    const d = detectPhone();
    if (d) {
      setDetected(d);
      setKind("phone");
      setMem(String(d.ramGB));
    }
    const ctl = new AbortController();
    fetch(`${apiBase}/v1/provider-insights`, { signal: ctl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { data?: Insight[] } | null) => Array.isArray(j?.data) && setInsights(j!.data!))
      .catch(() => undefined);
    return () => ctl.abort();
  }, []);
  const [tier, setTier] = useState<Tier | "all">("all");
  const [engine, setEngine] = useState<Engine | "all">("all");
  const [search, setSearch] = useState("");
  const [onlyFits, setOnlyFits] = useState(false);

  const k = KINDS.find((x) => x.key === kind)!;
  const memGB = Number(mem.replace(",", "."));
  const machine = kind === "phone" ? phoneOf(memGB > 0 ? memGB : 0) : machineOf(kind, memGB > 0 ? memGB : 0);
  const speedOf = (x: ModelFit): Speed | null => {
    const ins = insights?.find((i) => i.model === x.model.id);
    const sp = speedFor(x, machine, ins);
    if (!sp) return null;
    const price = ins?.price_out_micro ? Number(ins.price_out_micro.median) / 1e6 : Number(DEFAULT_PRICE[x.model.tier].out);
    return { tps: sp.tps, source: sp.source, nodes: sp.nodes, why: sp.why, ...(insights ? { earn: ins ? earningsPerDay(ins.paid_completion_tokens_7d, ins.live_nodes, sp.tps, price) : null } : {}) };
  };
  const graded = catalogFor(machine, { tier: tier === "all" ? undefined : tier, engine: engine === "all" ? undefined : engine, search });
  const shown = onlyFits ? graded.filter((x) => x.fit !== "no") : graded;
  const count = (f: Fit) => graded.filter((x) => x.fit === f).length;
  // For a phone: the best few it runs with room to spare: all-round models first, then the biggest (more parameters,
  // better answers).
  const general = (x: ModelFit) => Number(!x.model.bestFor?.includes("general"));
  const picks = kind === "phone" ? catalogFor(machine).filter((x) => x.fit === "yes").sort((a, b) => general(a) - general(b) || b.model.paramsB - a.model.paramsB).slice(0, 4) : [];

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
          {kind === "apple" ? " (macOS keeps the rest)" : kind === "cpu" ? " (60% of RAM; expect a slow model)" : kind === "phone" ? " (Android keeps the rest; phone models only)" : ""}. Of {graded.length} {graded.length === 1 ? "model" : "models"}: {count("yes")} fit, {count("tight")} tight, {count("no")} not for this machine.
        </p>
      </div>

      {kind === "phone" ? (
        <section className={styles.phone} aria-labelledby={`${uid}-phone`}>
          <h3 id={`${uid}-phone`} className={styles.tierTitle}>
            {detected?.os === "android" ? "Your phone can run" : `A ${memGB} GB Android phone can run`}
          </h3>
          {detected?.os === "ios" ? (
            <p className={styles.small}>
              An iPhone or iPad cannot run a CUSP node yet: the node runs on Android, in Termux.
            </p>
          ) : detected ? (
            <p className={styles.small}>
              {detected.known ? `Your browser says this phone has ${detected.ramGB === 8 ? "8 GB of RAM or more" : "about 6 GB of RAM"}` : "This looks like a phone; its RAM is a guess"}. Pick its real size above if it differs.
            </p>
          ) : null}
          {picks.length ? (
            <ul className={styles.picks}>
              {picks.map((x) => {
                const sp = speedOf(x);
                return (
                  <li key={x.model.id}>
                    <span className={styles.nameRow}>
                      <MakerLogo id={x.model.id} size={20} />
                      <span className={styles.name}>{x.model.label}</span>
                    </span>{" "}
                    <span className={styles.via}>
                      {gb(x.best?.weightsGiB ?? smallestDownloadGiB(x.model))} download{sp ? `, ${sp.source === "estimate" ? "about " : ""}${sp.tps} tokens a second${sp.source === "estimate" ? " (estimated)" : ""}` : ""}
                      {x.model.bestFor?.length ? `, best for ${x.model.bestFor.join(", ")}` : ""}
                      {x.best && !x.best.engines.includes("ollama") ? `; needs llama.cpp (pkg install llama-cpp)` : ""}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className={styles.small}>No phone model fits {memGB} GB with room to spare.</p>
          )}
          <p className={styles.small}>
            A phone node serves one request at a time with a 4096-token context, and only while the phone is charging, on Wi-Fi and cool. Set it up in Termux: <code>pkg install nodejs-lts git</code>, then the installer with <code>CUSP_INSTALL_METHOD=source</code>.
          </p>
        </section>
      ) : null}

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
                  <col className={styles.cSpeed} />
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
                    <th scope="col" title="Output tokens per second, measured or estimated">Tok/s</th>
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
                    <Row key={x.model.id} x={x} speed={speedOf(x)} />
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
      {!shown.length ? <p className={styles.empty}>No model matches. Clear the search or pick another size.</p> : null}

      <p className={styles.foot}>
        Every row is a pinned build: the exact Hugging Face commit, file and hash the gateway accepts, so receipts name the weights that really ran. {CATALOG.length} models today. Needs is the weights plus room for the full context; Tight means the weights fit with a shorter context. Tok/s says whether it was measured on CUSP nodes like this machine or estimated (from memory bandwidth, or for phones from published phone runs). A daily figure appears only for a model buyers paid for in the last 7 days: a day's share of that paid output, split with the nodes serving it now, at the providers' median price. It is an estimate, never more than the machine can generate; a model with no paid demand says so. Serve one with <code>cusp-node quickstart --model &lt;id&gt;</code>; on your own machine, <code>cusp-node models catalog --fits</code> prints this table for it. Any other model runs too, under your own name: <code>cusp-node models publish</code>.
      </p>
    </div>
  );
}
