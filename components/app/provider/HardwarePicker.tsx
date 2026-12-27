"use client";

/**
 * "Does my machine qualify?", as a picker: every way to run a node (a Mac, an NVIDIA GPU, a rented cloud GPU, a Docker
 * or Kubernetes server, an engine already running, CPU only), then that way's memory or GPU (a snapping segmented
 * slider), every catalogue model drawn to scale against the memory a model can use, and the exact command. The numbers
 * are the installer's own rules (lib/cusp/hardware.ts); the cloud GPUs and providers are node/cloud/src/gpus.ts's.
 * The hardware marks are components/providers/marks.tsx.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { NODE_INSTALL } from "@/lib/cusp/config";
import { BUILDS, CLOUD_GPUS, CLOUD_PROVIDERS, MACHINE_PRESETS, guessMachine, modelFits, modelMemoryGb, vllmBuild, type MachineKind } from "@/lib/cusp/hardware";
import { AppleMark, ChipMark, CloudMark, EngineMark, NvidiaMark, ServerMark } from "@/components/providers/marks";
import { useCopy } from "../api";
import { CodeBlock, cx } from "../ui";
import styles from "./HardwarePicker.module.css";

type Way = "apple" | "nvidia" | "cloud" | "server" | "engine" | "cpu";

const WAYS: { way: Way; name: string; title: string; detail: string; Mark: (p: { className?: string }) => ReactNode; size?: string }[] = [
  { way: "apple", name: "Apple silicon Mac", title: "Apple silicon", detail: "Mac with M1 to M4 · Ollama", Mark: AppleMark, size: styles.markApple },
  { way: "nvidia", name: "NVIDIA GPU", title: "GPU", detail: "Linux or Windows WSL · vLLM", Mark: NvidiaMark, size: styles.markNvidia },
  { way: "cloud", name: "Cloud GPU", title: "Cloud GPU", detail: "Rent one: RunPod, Lambda, AWS and more", Mark: CloudMark, size: styles.markIcon },
  { way: "server", name: "Docker or Kubernetes", title: "Docker or Kubernetes", detail: "Headless server, one container", Mark: ServerMark, size: styles.markIcon },
  { way: "engine", name: "Your own inference server", title: "Your own engine", detail: "vLLM, Ollama, llama.cpp, SGLang, LM Studio", Mark: EngineMark, size: styles.markIcon },
  { way: "cpu", name: "CPU only", title: "CPU only", detail: "No GPU · Ollama, slow", Mark: ChipMark, size: styles.markChip },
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

/** Engines `cusp-node init` connects to (node/README.md, "Engines"). */
const ENGINES: { kind: string; label: string; url: string; recognised: string; mapped: string; map?: string; hub?: boolean }[] = [
  { kind: "vllm", label: "vLLM", url: "http://127.0.0.1:8000", recognised: "/version and owned_by: vllm", mapped: "the Hugging Face repo it serves", hub: true },
  { kind: "ollama", label: "Ollama", url: "http://127.0.0.1:11434", recognised: "/api/version", mapped: "hf.co/<repo>:<quant> model names; a library tag such as qwen3:8b needs --map", map: "qwen3:8b=qwen/qwen3-8b" },
  { kind: "llama.cpp", label: "llama.cpp", url: "http://127.0.0.1:8080", recognised: "/props build_info", mapped: "the weights file name" },
  { kind: "sglang", label: "SGLang", url: "http://127.0.0.1:30000", recognised: "/get_server_info", mapped: "the Hugging Face repo it serves", hub: true },
  { kind: "lmstudio", label: "LM Studio", url: "http://127.0.0.1:1234", recognised: "/api/v0/models", mapped: "--map; a Q4_K_M build matches only a GGUF manifest of that quant", map: "<model name>=qwen/qwen3-8b" },
  { kind: "mlx", label: "MLX", url: "http://127.0.0.1:8080", recognised: "--engine mlx", mapped: "--map <name>=hf:<repo>, which pins the build from the Hub", map: "<model name>=hf:<repo>" },
  { kind: "openai-compatible", label: "Other", url: "http://127.0.0.1:8000", recognised: "--engine openai-compatible", mapped: "--map", map: "<model name>=qwen/qwen3-8b" },
];

const GPU_IMAGE = "ghcr.io/adityaakr/cusp-node:0.1.10-cuda";
const REPO = "https://github.com/Adityaakr/cusp-market";
const NO_QUICKSTART = `curl -fsSL https://cusp.fi/install.sh | CUSP_NO_QUICKSTART=1 sh`;
const OTHER_HOSTS = "Paperspace, CoreWeave, Azure, Hyperbolic or any host with an NVIDIA GPU and Docker";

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
  requestAnimationFrame(() => group?.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus());
}

type Stop = { key: string; short: string; examples: string; aria: string };

/** A snapping segmented slider: one radio per stop, a thumb that slides, examples under each stop. */
function Segments({ label, stops, value, onChange }: { label: string; stops: Stop[]; value: string; onChange: (key: string) => void }) {
  const at = Math.max(0, stops.findIndex((s) => s.key === value));
  return (
    <div className={styles.slider} style={{ ["--n" as string]: stops.length, ["--at" as string]: at }}>
      <div className={styles.segments} role="radiogroup" aria-label={label}>
        <span className={styles.thumb} aria-hidden="true" />
        {stops.map((s, i) => {
          const on = s.key === value;
          const unit = / GB$/.test(s.short);
          return (
            <button
              key={s.key}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={s.aria}
              tabIndex={on ? 0 : -1}
              className={cx(styles.segment, on && styles.segmentOn)}
              onClick={() => onChange(s.key)}
              onKeyDown={(e) => radioKeys(e, stops, i, (v) => onChange(v.key))}
            >
              {/^RTX /.test(s.short) ? <span className={styles.pre}>RTX</span> : null}
              {s.short.replace(/ GB$/, "").replace(/^RTX /, "")}
              {unit ? <span className={styles.unit}>GB</span> : null}
            </button>
          );
        })}
      </div>
      <div className={styles.examples} aria-hidden="true">
        {stops.map((s) => (
          <span key={s.key} className={cx(s.key === value && styles.exampleOn)}>
            {s.examples}
          </span>
        ))}
      </div>
      <p className={styles.exampleOne} aria-hidden="true">
        {stops[at]?.examples}
      </p>
    </div>
  );
}

/** Every catalogue model drawn to scale against the memory a model can use on this machine. */
function FitView({ machine, memText, scale, summary }: { machine: { kind: MachineKind; memGb: number }; memText?: string; scale: number; summary?: string }) {
  const usable = modelMemoryGb(machine);
  const fits = useMemo(() => modelFits(machine), [machine]);
  const count = fits.filter((f) => f.fits).length;
  const word = MEMORY_WORD[machine.kind];
  const pct = (gb: number) => `${Math.min(100, (gb / scale) * 100)}%`;
  return (
    <div className={styles.result} role="status" aria-live="polite">
      <p className={styles.verdict}>
        <b className={count ? styles.yes : styles.no}>{count ? `Qualifies: ${count} of ${fits.length} catalogue models fit` : "Not yet: no catalogue model fits"}</b>
        <span>
          {summary ?? `${memText} of ${word} gives about ${usable} GB for a model; ${USABLE_NOTE[machine.kind]}.`}
        </span>
      </p>
      <div className={styles.memory}>
        <div className={styles.memoryTrack} aria-hidden="true">
          <span className={styles.memoryAll} style={{ width: pct(machine.memGb) }} />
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
                {f.fits ? <span className={styles.mono}>{f.needGb} GB</span> : f.nvidiaOnly ? "Needs an NVIDIA GPU" : `Needs ${f.moreGb} GB more ${word}`}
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
  );
}

/** The largest catalogue model with a vLLM build that fits this much GPU memory (what the GPU image should serve). */
function imageModel(memGb: number) {
  const best = modelFits({ kind: "nvidia", memGb })
    .filter((f) => f.fits && f.engine === "vllm")
    .sort((a, b) => (b.needGb ?? 0) - (a.needGb ?? 0))[0];
  if (!best) return null;
  const build = vllmBuild(best.id);
  return build ? { id: best.id, label: best.label, ...build } : null;
}

function dockerRun(memGb: number, wallet: string) {
  const m = imageModel(memGb);
  if (!m) return null;
  // node/cloud's sizing table: on a 22.5 GB card (L4, A10) Qwen3 8B in bf16 leaves room for 24,576 tokens, not 32,768.
  const ctx = memGb < 24 && m.id === "qwen/qwen3-8b" ? "\n  -e VLLM_MAX_MODEL_LEN=24576 \\" : "";
  return {
    model: m,
    code: `docker run -d --name cusp-node --gpus all --restart unless-stopped \\
  -v cusp-data:/data -p 127.0.0.1:8080:8080 \\
  -e CUSP_PROVIDER=${wallet} \\
  -e VLLM_MODEL=${m.repo} \\
  -e VLLM_REVISION=${m.revision} \\${ctx}
  ${GPU_IMAGE}`,
  };
}

/** Later setup steps, numbered on from the picker's own four. */
export type SetupStep = { title: string; body: ReactNode };

function Step({ n, title, children }: { n: number; title: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.step}>
      <p className={styles.stepHead}>
        <span className={styles.num}>{n}</span>
        {title}
      </p>
      {children}
    </div>
  );
}

export function HardwarePicker({ then = [], wallet }: { then?: SetupStep[]; wallet?: string }) {
  const copy = useCopy();
  const guess = useGuess();
  const touched = useRef(false);
  const [way, setWay] = useState<Way>("apple");
  const [key, setKey] = useState("apple-16");
  const [serverKey, setServerKey] = useState("nvidia-24");
  const [gpu, setGpu] = useState("l4");
  const [provider, setProvider] = useState<string>("runpod");
  const [engine, setEngine] = useState("vllm");
  useEffect(() => {
    const p = MACHINE_PRESETS.find((x) => x.key === guess);
    if (p && !touched.current) {
      setKey(p.key);
      setWay(p.machine.kind);
    }
  }, [guess]);
  const touch = () => (touched.current = true);
  const addr = wallet ?? "<your wallet address>";
  const onCopy = (what: string) => (c: string) => copy(c, what);

  const pickWay = (w: Way) => {
    touch();
    if (w === way) return;
    if (w === "apple" || w === "nvidia" || w === "cpu") {
      const cur = MACHINE_PRESETS.find((p) => p.key === key)!;
      const options = MACHINE_PRESETS.filter((p) => p.machine.kind === w);
      const near = options.reduce((a, b) => (Math.abs(b.machine.memGb - cur.machine.memGb) < Math.abs(a.machine.memGb - cur.machine.memGb) ? b : a));
      setKey(near.key);
    }
    setWay(w);
  };

  const preset = MACHINE_PRESETS.find((p) => p.key === key)!;
  const kind = preset.machine.kind;
  const presetStops = (k: MachineKind): Stop[] =>
    MACHINE_PRESETS.filter((p) => p.machine.kind === k).map((p) => ({
      key: p.key,
      short: STOPS[p.key]!.short,
      examples: STOPS[p.key]!.examples,
      aria: `${STOPS[p.key]!.short.replace("–", " to ")}, for example ${STOPS[p.key]!.examples}`,
    }));
  const memOf = (k: string) => STOPS[k]!.short.replace(/^(\d+)–(\d+)/, "$1 to $2");
  const scaleOf = (k: MachineKind) => Math.max(...MACHINE_PRESETS.filter((p) => p.machine.kind === k).map((p) => p.machine.memGb));

  const cloudGpu = CLOUD_GPUS.find((g) => g.id === gpu)!;
  const offered = CLOUD_PROVIDERS.filter((p) => (cloudGpu.providers as readonly string[]).includes(p.id));
  const cloudChoices = [...offered.map((p) => ({ id: p.id as string, label: p.label, logo: p.logo as string | null })), { id: "any", label: "Any other host", logo: null }];
  const pickGpu = (id: string) => {
    touch();
    setGpu(id);
    const g = CLOUD_GPUS.find((x) => x.id === id)!;
    if (provider !== "any" && !(g.providers as readonly string[]).includes(provider)) setProvider(g.providers[0]!);
  };
  const cloudProvider = CLOUD_PROVIDERS.find((p) => p.id === provider);
  const serverPreset = MACHINE_PRESETS.find((p) => p.key === serverKey)!;
  const eng = ENGINES.find((e) => e.kind === engine)!;
  const local = way === "apple" || way === "nvidia" || way === "cpu" || way === "engine";

  let step2: ReactNode;
  let step3: ReactNode;
  let install: ReactNode;
  if (way === "apple" || way === "nvidia" || way === "cpu") {
    step2 = (
      <Step n={2} title={`Its ${MEMORY_WORD[kind]}`}>
        <Segments label={`${MEMORY_WORD[kind]} size`} stops={presetStops(kind)} value={key} onChange={(k) => (touch(), setKey(k))} />
      </Step>
    );
    step3 = (
      <Step n={3} title="What it can serve">
        <FitView machine={preset.machine} memText={memOf(key)} scale={scaleOf(kind)} />
      </Step>
    );
    const label = way === "apple" ? "macOS · Terminal" : way === "nvidia" ? "Linux with the NVIDIA driver · shell" : "Linux or macOS · shell";
    const note =
      way === "apple"
        ? "Installs into ~/.cusp with no sudo. Quickstart serves a model already on this Mac, a catalogue build as itself and any other under your own name, or installs Ollama and pulls one that fits."
        : way === "nvidia"
          ? "With an NVIDIA GPU, quickstart picks vLLM, the engine that can reach the re-executed tier."
          : "Runs the model on Ollama. CPU-only nodes are slow, so they score low on throughput and get fewer requests.";
    install = (
      <>
        <CodeBlock code={NODE_INSTALL} label={label} onCopy={onCopy("Install command copied")} />
        <p className={styles.hint}>{note}</p>
      </>
    );
  } else if (way === "cloud") {
    step2 = (
      <Step n={2} title="The GPU to rent">
        <Segments
          label="GPU type"
          stops={CLOUD_GPUS.map((g) => ({
            key: g.id,
            short: g.short,
            examples: `${g.label.match(/\d+ GB$/)![0]} VRAM`,
            aria: `${g.label}, offered by ${g.providers.map((p) => CLOUD_PROVIDERS.find((x) => x.id === p)!.label).join(", ")}`,
          }))}
          value={gpu}
          onChange={pickGpu}
        />
        <p className={styles.subHead}>Where</p>
        <div className={styles.hosts} role="radiogroup" aria-label="Cloud provider">
          {cloudChoices.map((c, i) => {
            const on = c.id === provider;
            return (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={c.label}
                tabIndex={on ? 0 : -1}
                className={cx(styles.host, on && styles.hostOn)}
                onClick={() => (touch(), setProvider(c.id))}
                onKeyDown={(e) => radioKeys(e, cloudChoices, i, (v) => (touch(), setProvider(v.id)))}
              >
                {c.logo ? <span className={styles.hostLogo} style={{ ["--logo" as string]: `url(${c.logo})` }} aria-hidden="true" /> : <span className={styles.hostText}>{c.label}</span>}
              </button>
            );
          })}
        </div>
        <p className={styles.hint}>
          {provider === "any"
            ? `${OTHER_HOSTS}: run the GPU image yourself, or SSH in and use the installer.`
            : `Listed: the providers cusp-node cloud can rent the ${cloudGpu.short} from. Elsewhere (${OTHER_HOSTS.replace(" or any host with an NVIDIA GPU and Docker", "")}), pick Any other host.`}
        </p>
      </Step>
    );
    step3 = (
      <Step n={3} title="What it can serve">
        <FitView machine={{ kind: "nvidia", memGb: cloudGpu.memoryGiB }} scale={80} summary={`The ${cloudGpu.label} reports about ${cloudGpu.memoryGiB} GB of VRAM, and all of it can hold a model.`} />
      </Step>
    );
    const run = dockerRun(cloudGpu.memoryGiB, addr);
    install =
      provider === "any" ? (
        <>
          {run ? <CodeBlock code={run.code} label={`On the GPU host · Docker · serves ${run.model.label}`} onCopy={onCopy("Docker command copied")} /> : null}
          <CodeBlock code={`ssh <your GPU host>\ncurl -fsSL https://cusp.fi/install.sh | sh`} label="Or over SSH · shell" onCopy={onCopy("Commands copied")} />
          <p className={styles.hint}>The node dials out to the gateway, so the host needs only outbound internet: no open port, domain or tunnel. Put a persistent disk on /data: it holds the receipt key.</p>
        </>
      ) : (
        <>
          <CodeBlock
            code={`${NO_QUICKSTART}   # on your own computer\n${cloudProvider!.auth}\ncusp-node cloud up --provider ${provider} --gpu ${gpu} --wallet ${addr}`}
            label={`Your computer · rents the ${cloudGpu.short} at ${cloudProvider!.label}`}
            onCopy={onCopy("Commands copied")}
          />
          <p className={styles.hint}>
            cloud up shows the price where the provider gives one and asks before it spends; add --dry-run to see exactly what it would send. The node&apos;s receipt key is made on your computer and your wallet&apos;s private key never leaves it. The node dials out, so it needs no open port.
            {provider === "vast" || provider === "runpod" ? " Hosts run by third parties can read what is in the machine's memory, including prompts." : ""} cusp-node cloud down stops it, and the bill.
          </p>
        </>
      );
  } else if (way === "server") {
    step2 = (
      <Step n={2} title="Its GPU's VRAM">
        <Segments label="VRAM size" stops={presetStops("nvidia")} value={serverKey} onChange={(k) => (touch(), setServerKey(k))} />
      </Step>
    );
    step3 = (
      <Step n={3} title="What it can serve">
        <FitView machine={serverPreset.machine} memText={memOf(serverKey)} scale={80} />
      </Step>
    );
    const run = dockerRun(serverPreset.machine.memGb, addr);
    const helmGpu = serverPreset.machine.memGb >= 80 ? "a100-80gb" : serverPreset.machine.memGb >= 44 ? "l40s" : serverPreset.machine.memGb >= 24 ? "rtx4090" : null;
    install = (
      <>
        {run ? (
          <CodeBlock code={run.code} label={`Docker · image ${GPU_IMAGE.split(":")[0]} · serves ${run.model.label}`} onCopy={onCopy("Docker command copied")} />
        ) : null}
        <CodeBlock
          code={`git clone ${REPO} && cd cusp-market\nsh node/docker/up.sh        # NVIDIA → vLLM, otherwise Ollama on the CPU${
            helmGpu && run
              ? `\n\n# Kubernetes: make the receipt keys first (cusp-node cloud keys --count 1 --out keys)\nhelm install cusp-gpu-node node/cloud/helm/cusp-gpu-node \\\n  --set providerWallet=${addr} --set gpu=${helmGpu} --set model=${run.model.id}`
              : ""
          }`}
          label={helmGpu && run ? "Docker Compose or Kubernetes · shell" : "Docker Compose · shell"}
          onCopy={onCopy("Commands copied")}
        />
        <p className={styles.hint}>
          One container runs the engine and cusp-node. It dials out to the gateway, so the server needs only outbound internet. Keep /data on a persistent volume: it holds the receipt key.
          {run ? "" : " With this much VRAM no vLLM build fits, so up.sh runs Ollama instead."}
        </p>
      </>
    );
  } else {
    step2 = (
      <Step n={2} title="Your engine">
        <div className={styles.engines} role="radiogroup" aria-label="Inference engine">
          {ENGINES.map((e, i) => {
            const on = e.kind === engine;
            return (
              <button
                key={e.kind}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={e.kind === "openai-compatible" ? "Any other server with a /v1 chat completions API" : e.label}
                tabIndex={on ? 0 : -1}
                className={cx(styles.engine, on && styles.engineOn)}
                onClick={() => (touch(), setEngine(e.kind))}
                onKeyDown={(ev) => radioKeys(ev, ENGINES, i, (v) => (touch(), setEngine(v.kind)))}
              >
                <span>{e.label}</span>
                <span className={styles.mono}>{e.kind === "openai-compatible" ? "any /v1 API" : `:${e.url.split(":").pop()}`}</span>
              </button>
            );
          })}
        </div>
      </Step>
    );
    step3 = (
      <Step n={3} title="How the node connects to it">
        <div className={styles.result}>
          <dl className={styles.facts}>
            <div>
              <dt>Recognised by</dt>
              <dd className={styles.mono}>{eng.recognised}</dd>
            </div>
            <div>
              <dt>Matched to the catalogue by</dt>
              <dd>{eng.mapped}</dd>
            </div>
            <div>
              <dt>Requests and receipts</dt>
              <dd>Every request goes through the engine&apos;s /v1/chat/completions with usage on, so each receipt carries the engine&apos;s own token counts.</dd>
            </div>
          </dl>
          <p className={styles.subHead}>Catalogue models it can announce</p>
          <ul className={styles.chips}>
            {BUILDS.map((b) => {
              const repo = eng.hub ? b.builds.find((x) => x.engine === "vllm")?.repo : null;
              return (
                <li key={b.id}>
                  {b.label}
                  {repo ? <span className={styles.mono}>{repo}</span> : null}
                </li>
              );
            })}
          </ul>
          <p className={styles.hint}>A model that matches nothing is not announced, and a different quantization is a different build, so a Q3 file never passes as Q4.</p>
        </div>
      </Step>
    );
    install = (
      <>
        <CodeBlock
          code={`${NO_QUICKSTART}\ncusp-node init --engine ${eng.kind} --engine-url ${eng.url}${eng.map ? ` \\\n  --map ${eng.map}` : ""}`}
          label="Next to your engine · shell"
          onCopy={onCopy("Commands copied")}
        />
        <p className={styles.hint}>
          {eng.kind === "mlx" || eng.kind === "openai-compatible"
            ? "Give the engine kind and URL; --map names the catalogue model each local model serves."
            : `init also finds ${eng.label} on its usual port by itself; the flags make the choice explicit.`}{" "}
          CUSP_NO_QUICKSTART=1 installs cusp-node without setting up an engine of its own.
        </p>
        <CodeBlock
          code={"cusp-node models inspect ~/models/<file>.gguf   # format, family, quantization; loads nothing\ncusp-node quickstart --model-path ~/models/<file>.gguf"}
          label="A model file instead of a server · shell"
          onCopy={onCopy("Commands copied")}
        />
        <p className={styles.hint}>
          Point quickstart at a GGUF file or a model folder. It reads the file&apos;s header, matches it to the catalogue with the quantization it really has, and imports a listed build into Ollama with no download. Other builds are reported as not in the catalogue yet.
        </p>
      </>
    );
  }

  return (
    <div className={styles.picker}>
      <Step n={1} title="How you will run it">
        <div className={styles.kinds} role="radiogroup" aria-label="Way to run a node">
          {WAYS.map((k, i) => {
            const on = k.way === way;
            return (
              <button
                key={k.way}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={`${k.name}: ${k.detail}`}
                tabIndex={on ? 0 : -1}
                className={cx(styles.kind, on && styles.kindOn)}
                onClick={() => pickWay(k.way)}
                onKeyDown={(e) => radioKeys(e, WAYS, i, (v) => pickWay(v.way))}
              >
                <span className={styles.markBox}>
                  <k.Mark className={k.size} />
                </span>
                <span className={styles.kindTitle}>{k.title}</span>
                <span className={styles.kindDetail}>{k.detail}</span>
              </button>
            );
          })}
        </div>
        <div className={styles.soon}>
          <span className={styles.soonTag}>Coming soon</span>
          <span>
            <b>AMD GPUs (ROCm) and Intel GPUs.</b> The installer sizes and starts a node on NVIDIA and Apple GPUs only today.
          </span>
        </div>
        {guess && !touched.current && (way === "apple" || way === "nvidia") ? (
          <p className={styles.hint}>Preselected from what this browser can see. Browsers cannot read memory size, so check step 2.</p>
        ) : null}
      </Step>

      {step2}
      {step3}

      <Step n={4} title={way === "cloud" ? "Launch" : way === "engine" ? "Install and connect" : "Install"}>
        {install}
      </Step>

      {local && then.length ? (
        <div className={styles.then}>
          {(way === "engine"
            ? [
                then[0]!,
                {
                  title: "Start serving",
                  body: (
                    <>
                      <p>start connects to the gateway; admission checks run on first connect.</p>
                      <CodeBlock code={"cusp-node start\ncusp-node checks   # admission results and what to fix"} label="shell" onCopy={onCopy("Commands copied")} />
                    </>
                  ),
                },
              ]
            : then
          ).map((t, i) => (
            <Step key={t.title} n={5 + i} title={t.title}>
              {t.body}
            </Step>
          ))}
        </div>
      ) : null}
    </div>
  );
}
