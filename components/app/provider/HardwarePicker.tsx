"use client";

/**
 * "Does my machine qualify?", as a picker: the kind of machine (three cards with the makers' marks), its memory (a
 * snapping segmented slider with example machines), then every catalogue model drawn to scale against the memory a
 * model can use, and the install command. The numbers are the installer's own rules (lib/cusp/hardware.ts).
 * Logos: Apple's from apple.com's global nav, NVIDIA's from its brand file, used to name the hardware (public/logos/SOURCES.md).
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { NODE_INSTALL } from "@/lib/cusp/config";
import { MACHINE_PRESETS, guessMachine, modelFits, modelMemoryGb, type MachineKind } from "@/lib/cusp/hardware";
import { useCopy } from "../api";
import { CodeBlock, cx } from "../ui";
import styles from "./HardwarePicker.module.css";

function AppleMark() {
  return (
    <svg viewBox="0 12 14 17" className={styles.markApple} aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="m13.0729 17.6825a3.61 3.61 0 0 0 -1.7248 3.0365 3.5132 3.5132 0 0 0 2.1379 3.2223 8.394 8.394 0 0 1 -1.0948 2.2618c-.6816.9812-1.3943 1.9623-2.4787 1.9623s-1.3633-.63-2.613-.63c-1.2187 0-1.6525.6507-2.644.6507s-1.6834-.9089-2.4787-2.0243a9.7842 9.7842 0 0 1 -1.6628-5.2776c0-3.0984 2.014-4.7405 3.9969-4.7405 1.0535 0 1.9314.6919 2.5924.6919.63 0 1.6112-.7333 2.8092-.7333a3.7579 3.7579 0 0 1 3.1604 1.5802zm-3.7284-2.8918a3.5615 3.5615 0 0 0 .8469-2.22 1.5353 1.5353 0 0 0 -.031-.32 3.5686 3.5686 0 0 0 -2.3445 1.2084 3.4629 3.4629 0 0 0 -.8779 2.1585 1.419 1.419 0 0 0 .031.2892 1.19 1.19 0 0 0 .2169.0207 3.0935 3.0935 0 0 0 2.1586-1.1368z"
      />
    </svg>
  );
}

function NvidiaMark() {
  return (
    <svg viewBox="0 0 974.7 179.7" className={styles.markNvidia} aria-hidden="true" focusable="false">
      <g fill="currentColor">
        <path d="M962.1,144.1v-2.7h1.7c0.9,0,2.2,0.1,2.2,1.2s-0.7,1.5-1.8,1.5H962.1 M962.1,146h1.2l2.7,4.7h2.9l-3-4.9 c1.5,0.1,2.7-1,2.8-2.5c0-0.1,0-0.3,0-0.4c0-2.6-1.8-3.4-4.8-3.4h-4.3v11.2h2.5L962.1,146 M974.7,145.1c0-6.6-5.1-10.4-10.8-10.4 s-10.8,3.8-10.8,10.4s5.1,10.4,10.8,10.4S974.7,151.7,974.7,145.1 M971.5,145.1c0.2,4.2-3.1,7.8-7.3,8c-0.1,0-0.2,0-0.3,0l0,0 c-4.4,0.2-8.1-3.3-8.3-7.7c-0.2-4.4,3.3-8.1,7.7-8.3c4.4-0.2,8.1,3.3,8.3,7.7C971.5,144.9,971.5,145,971.5,145.1z" />
        <path d="M578.2,34v118h33.3V34H578.2z M316.2,33.8v118.1h33.6V60.2l26.2,0.1c8.6,0,14.6,2.1,18.7,6.5 c5.3,5.6,7.4,14.7,7.4,31.2v53.9h32.6V86.7c0-46.6-29.7-52.9-58.7-52.9H316.2z M631.9,34v118h54c28.8,0,38.2-4.8,48.3-15.5 c7.2-7.5,11.8-24.1,11.8-42.2c0-16.6-3.9-31.4-10.8-40.6C723,37.2,705.2,34,678.6,34L631.9,34z M664.9,59.6h14.3 c20.8,0,34.2,9.3,34.2,33.5s-13.4,33.6-34.2,33.6h-14.3L664.9,59.6z M530.2,34l-27.8,93.5L475.8,34h-36l38,118h48l38.4-118H530.2z M761.6,152h33.3V34h-33.3L761.6,152z M855,34l-46.5,117.9h32.8l7.4-20.9h55l7,20.8h35.7L899.5,34H855z M876.6,55.5l20.2,55.2h-41 L876.6,55.5z" />
        <path d="M101.3,53.6V37.4c1.6-0.1,3.2-0.2,4.8-0.2c44.4-1.4,73.5,38.2,73.5,38.2S148.2,119,114.5,119 c-4.5,0-8.9-0.7-13.1-2.1V67.7c17.3,2.1,20.8,9.7,31.1,27l23.1-19.4c0,0-16.9-22.1-45.3-22.1C107.3,53.1,104.3,53.3,101.3,53.6 M101.3,0v24.2c1.6-0.1,3.2-0.2,4.8-0.3c61.7-2.1,102,50.6,102,50.6s-46.2,56.2-94.3,56.2c-4.2,0-8.3-0.4-12.4-1.1v15 c3.4,0.4,6.9,0.7,10.3,0.7c44.8,0,77.2-22.9,108.6-49.9c5.2,4.2,26.5,14.3,30.9,18.7c-29.8,25-99.3,45.1-138.7,45.1 c-3.8,0-7.4-0.2-11-0.6v21.1h170.2V0L101.3,0z M101.3,116.9v12.8c-41.4-7.4-52.9-50.5-52.9-50.5s19.9-22,52.9-25.6v14h-0.1 c-17.3-2.1-30.9,14.1-30.9,14.1S78,109,101.3,116.9 M27.8,77.4c0,0,24.5-36.2,73.6-40V24.2C47,28.6,0,74.6,0,74.6s26.6,77,101.3,84 v-14C46.5,137.8,27.8,77.4,27.8,77.4z" />
      </g>
    </svg>
  );
}

function ChipMark() {
  return (
    <svg viewBox="0 0 32 32" className={styles.markChip} aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
        <rect x="8" y="8" width="16" height="16" rx="2.5" />
        <rect x="12.5" y="12.5" width="7" height="7" rx="1" />
        <path d="M12 8V4M16 8V4M20 8V4M12 28v-4M16 28v-4M20 28v-4M8 12H4M8 16H4M8 20H4M28 12h-4M28 16h-4M28 20h-4" />
      </g>
    </svg>
  );
}

const KINDS: { kind: MachineKind; name: string; title: string; detail: string; Mark: () => ReactNode }[] = [
  { kind: "apple", name: "Apple silicon Mac", title: "Apple silicon", detail: "Mac with M1 to M4 · Ollama", Mark: AppleMark },
  { kind: "nvidia", name: "NVIDIA GPU", title: "GPU", detail: "Linux or Windows WSL · vLLM", Mark: NvidiaMark },
  { kind: "cpu", name: "CPU only", title: "CPU only", detail: "No GPU · Ollama, slow", Mark: ChipMark },
];

/** Short labels for the slider and example machines under each stop. */
const STOPS: Record<string, { short: string; examples: string }> = {
  "apple-8": { short: "8 GB", examples: "MacBook Air M1, M2" },
  "apple-16": { short: "16 GB", examples: "MacBook Air M3, Mac mini M4" },
  "apple-24": { short: "24 GB", examples: "MacBook Air M3, MacBook Pro M4" },
  "apple-36": { short: "32–48 GB", examples: "MacBook Pro M3 Pro, M4 Pro" },
  "apple-64": { short: "64+ GB", examples: "MacBook Pro M3 Max, Mac Studio" },
  "nvidia-8": { short: "8 GB", examples: "RTX 3070, 4060" },
  "nvidia-12": { short: "12 GB", examples: "RTX 3060, 4070" },
  "nvidia-16": { short: "16 GB", examples: "RTX 4080, A4000" },
  "nvidia-24": { short: "24 GB", examples: "RTX 4090, 3090, L4" },
  "nvidia-48": { short: "40–48 GB", examples: "A100 40GB, L40S, A6000" },
  "nvidia-80": { short: "80 GB", examples: "A100 80GB, H100" },
  "cpu-16": { short: "16 GB", examples: "Laptop or mini PC" },
  "cpu-32": { short: "32+ GB", examples: "Desktop or server" },
};

const MEMORY_WORD: Record<MachineKind, string> = { apple: "unified memory", nvidia: "VRAM", cpu: "RAM" };
const USABLE_NOTE: Record<MachineKind, string> = {
  apple: "macOS leaves about two thirds of unified memory to a model",
  nvidia: "all of the GPU's memory can hold a model",
  cpu: "about 60% of RAM can hold a model",
};
const INSTALL: Record<MachineKind, { label: string; note: string }> = {
  apple: { label: "macOS · Terminal", note: "Installs into ~/.cusp with no sudo, offers to install Ollama, pulls the model that fits and connects." },
  nvidia: { label: "Linux with the NVIDIA driver · shell", note: "With an NVIDIA GPU, quickstart picks vLLM, the engine that can reach the re-executed tier." },
  cpu: { label: "Linux or macOS · shell", note: "Runs the model on Ollama. CPU-only nodes are slow, so they score low on throughput and get fewer requests." },
};

function useGuess(): string | null {
  const [g, setG] = useState<string | null>(null);
  useEffect(() => {
    try {
      const gl = document.createElement("canvas").getContext("webgl") as WebGLRenderingContext | null;
      const ext = gl?.getExtension("WEBGL_debug_renderer_info");
      const renderer = gl && ext ? (gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) as string) : null;
      setG(guessMachine({ renderer, platform: navigator.platform }));
    } catch {
      setG(null);
    }
  }, []);
  return g;
}

/** Arrow keys, Home and End move the choice in a radio group and focus it (roving tabindex). */
function radioKeys<T>(e: KeyboardEvent<HTMLElement>, list: T[], at: number, choose: (v: T) => void) {
  const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
  const to = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : step ? (at + step + list.length) % list.length : -1;
  if (to < 0) return;
  e.preventDefault();
  choose(list[to]!);
  const group = e.currentTarget.closest('[role="radiogroup"]');
  requestAnimationFrame(() => (group?.querySelectorAll<HTMLElement>('[role="radio"]')[to])?.focus());
}

/** Later setup steps, numbered on from the picker's own four. */
export type SetupStep = { title: string; body: ReactNode };

export function HardwarePicker({ then = [] }: { then?: SetupStep[] }) {
  const copy = useCopy();
  const guess = useGuess();
  const [key, setKey] = useState("apple-16");
  const touched = useRef(false);
  useEffect(() => {
    if (guess && !touched.current) setKey(guess);
  }, [guess]);
  const choose = (k: string) => {
    touched.current = true;
    setKey(k);
  };

  const preset = MACHINE_PRESETS.find((p) => p.key === key) ?? MACHINE_PRESETS[1]!;
  const kind = preset.machine.kind;
  const stops = MACHINE_PRESETS.filter((p) => p.machine.kind === kind);
  const at = stops.findIndex((p) => p.key === key);
  const scale = Math.max(...stops.map((p) => p.machine.memGb));
  const usable = modelMemoryGb(preset.machine);
  const fits = useMemo(() => modelFits(preset.machine), [preset]);
  const count = fits.filter((f) => f.fits).length;
  const pct = (gb: number) => `${Math.min(100, (gb / scale) * 100)}%`;
  const memText = STOPS[key]!.short.replace(/^(\d+)–(\d+)/, "$1 to $2");

  const pickKind = (k: MachineKind) => {
    if (k === kind) return;
    const options = MACHINE_PRESETS.filter((p) => p.machine.kind === k);
    const near = options.reduce((a, b) => (Math.abs(b.machine.memGb - preset.machine.memGb) < Math.abs(a.machine.memGb - preset.machine.memGb) ? b : a));
    choose(near.key);
  };

  return (
    <div className={styles.picker}>
      <div className={styles.step}>
        <p className={styles.stepHead}>
          <span className={styles.num}>1</span>Your machine
        </p>
        <div className={styles.kinds} role="radiogroup" aria-label="Kind of machine">
          {KINDS.map((k, i) => {
            const on = k.kind === kind;
            return (
              <button
                key={k.kind}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={`${k.name}: ${k.detail}`}
                tabIndex={on ? 0 : -1}
                className={cx(styles.kind, on && styles.kindOn)}
                onClick={() => pickKind(k.kind)}
                onKeyDown={(e) => radioKeys(e, KINDS, i, (v) => pickKind(v.kind))}
              >
                <span className={styles.markBox}>
                  <k.Mark />
                </span>
                <span className={styles.kindTitle}>{k.title}</span>
                <span className={styles.kindDetail}>{k.detail}</span>
              </button>
            );
          })}
        </div>
        {guess && guess === key && !touched.current ? (
          <p className={styles.hint}>Preselected from what this browser can see. Browsers cannot read memory size, so check step 2.</p>
        ) : null}
      </div>

      <div className={styles.step}>
        <p className={styles.stepHead}>
          <span className={styles.num}>2</span>Its {MEMORY_WORD[kind]}
        </p>
        <div className={styles.slider} style={{ ["--n" as string]: stops.length, ["--at" as string]: at }}>
          <div className={styles.segments} role="radiogroup" aria-label={`${MEMORY_WORD[kind]} size`}>
            <span className={styles.thumb} aria-hidden="true" />
            {stops.map((p, i) => {
              const on = p.key === key;
              return (
                <button
                  key={p.key}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={`${STOPS[p.key]!.short.replace("–", " to ")}, for example ${STOPS[p.key]!.examples}`}
                  tabIndex={on ? 0 : -1}
                  className={cx(styles.segment, on && styles.segmentOn)}
                  onClick={() => choose(p.key)}
                  onKeyDown={(e) => radioKeys(e, stops, i, (v) => choose(v.key))}
                >
                  {STOPS[p.key]!.short.replace(/ GB$/, "")}
                  <span className={styles.unit}>GB</span>
                </button>
              );
            })}
          </div>
          <div className={styles.examples} aria-hidden="true">
            {stops.map((p) => (
              <span key={p.key} className={cx(p.key === key && styles.exampleOn)}>
                {STOPS[p.key]!.examples}
              </span>
            ))}
          </div>
          <p className={styles.exampleOne} aria-hidden="true">
            For example {STOPS[key]!.examples}
          </p>
        </div>
      </div>

      <div className={styles.step}>
        <p className={styles.stepHead}>
          <span className={styles.num}>3</span>What it can serve
        </p>
        <div className={styles.result} role="status" aria-live="polite">
          <p className={styles.verdict}>
            <b className={count ? styles.yes : styles.no}>{count ? `Qualifies: ${count} of ${fits.length} catalogue models fit` : "Not yet: no catalogue model fits"}</b>
            <span>
              {memText} of {MEMORY_WORD[kind]} gives about {usable} GB for a model; {USABLE_NOTE[kind]}.
            </span>
          </p>

          <div className={styles.memory}>
            <div className={styles.memoryTrack} aria-hidden="true">
              <span className={styles.memoryAll} style={{ width: pct(preset.machine.memGb) }} />
              <span className={styles.memoryUsable} style={{ width: pct(usable) }} />
              <span className={styles.limit} style={{ left: pct(usable) }} />
            </div>
            <p className={styles.memoryScale}>
              <span>0</span>
              <span>
                <span className={styles.keyUsable} aria-hidden="true" />
                {usable} GB for a model
              </span>
              <span>{scale} GB</span>
            </p>
          </div>

          <ul className={styles.models}>
            {fits.map((f) => (
              <li key={f.id} className={cx(styles.model, !f.fits && styles.modelOff)}>
                <div className={styles.modelHead}>
                  <span className={styles.modelName}>{f.label}</span>
                  {f.engine ? (
                    <span className={styles.mono}>
                      {f.engine === "vllm" ? "vLLM" : "Ollama"} · {f.quantization}
                    </span>
                  ) : null}
                  <span className={styles.modelNeed}>
                    {f.fits ? (
                      <span className={styles.mono}>{f.needGb} GB</span>
                    ) : f.nvidiaOnly ? (
                      "Needs an NVIDIA GPU"
                    ) : (
                      <>
                        Needs {f.moreGb} GB more {MEMORY_WORD[kind]}
                      </>
                    )}
                  </span>
                </div>
                <div className={styles.track} aria-hidden="true">
                  {f.needGb ? <span className={styles.block} style={{ width: pct(f.needGb) }} /> : null}
                  <span className={styles.limit} style={{ left: pct(usable) }} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className={styles.step}>
        <p className={styles.stepHead}>
          <span className={styles.num}>4</span>Install
        </p>
        <CodeBlock code={NODE_INSTALL} label={INSTALL[kind].label} onCopy={(c) => copy(c, "Install command copied")} />
        <p className={styles.hint}>{INSTALL[kind].note}</p>
      </div>

      {then.length ? (
        <div className={styles.then}>
          {then.map((t, i) => (
            <div key={t.title} className={styles.step}>
              <p className={styles.stepHead}>
                <span className={styles.num}>{5 + i}</span>
                {t.title}
              </p>
              {t.body}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
