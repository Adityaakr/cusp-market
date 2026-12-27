"use client";

/**
 * "Run a node" setup dialog: three steps (hardware, install, connect), opened by the home page's Run a node buttons
 * and any other link to #node-setup. On every step it links to /providers, the full case for running a node. Built on the native <dialog> (focus trap, Esc to close), in the site's tokens.
 *
 * Every number shown is real or computed from live data: model fits use the node installer's own memory rules
 * (lib/cusp/hardware.ts, shared with the provider console at /app/provider), prices come from GET /v1/models/{id}/endpoints, and the connection chip polls
 * GET /v1/node/status?signer=. Nothing is estimated for the operator's earnings beyond price × tokens.
 */
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { apiBase, repoUrl } from "@/lib/site";
import {
  BUILDS,
  MACHINE_PRESETS,
  guessMachine,
  qualify,
} from "@/lib/cusp/hardware";
import styles from "./NodeSetup.module.css";

/** Served by the site from node/install/install.sh (scripts/sync-install.mjs); the source is linked for reading. */
const INSTALL_URL = "https://cusp.fi/install.sh";
const INSTALL_SOURCE = "https://github.com/Adityaakr/cusp-market/blob/main/node/install/install.sh";
const HASH = "#node-setup";
/** The published images of this node release (a test in node/cloud keeps the version current). */
const NODE_IMAGE = "ghcr.io/adityaakr/cusp-node:0.1.10";
const GPU_IMAGE = "ghcr.io/adityaakr/cusp-node:0.1.10-cuda";
const REGISTER =
  "cusp-node register --name <your name> --price-in 0.05 --price-out 0.20";

type Platform = "macos" | "linux" | "docker" | "cloud";

const platforms: { id: Platform; label: string }[] = [
  { id: "macos", label: "macOS" },
  { id: "linux", label: "Linux" },
  { id: "docker", label: "Docker" },
  { id: "cloud", label: "Cloud GPU" },
];

/** Pinned vLLM revision of the build the cloud sample serves (node/install/src/models.ts). */
const CLOUD_MODEL = {
  id: "openai/gpt-oss-20b",
  revision: "6cee5e81ee83917806bbde320786a8fb61efebee",
};

function installFor(p: Platform): { code: string; note: string } {
  switch (p) {
    case "macos":
      return {
        code: `curl -fsSL ${INSTALL_URL} | sh`,
        note: "Installs into ~/.cusp with no sudo, then runs cusp-node quickstart: it uses a model you already have, or offers to install Ollama and download one that fits, and connects.",
      };
    case "linux":
      return {
        code: `curl -fsSL ${INSTALL_URL} | sh`,
        note: "Same installer. With an NVIDIA GPU, quickstart picks vLLM, the engine that can reach the re-executed tier.",
      };
    case "docker":
      return {
        code: `git clone ${repoUrl} && cd cusp-market
export CUSP_NODE_IMAGE=${NODE_IMAGE}
docker compose -f node/docker/compose.cpu.yml pull cusp-node
docker compose -f node/docker/compose.cpu.yml up -d --no-build`,
        note: "Runs the node beside Ollama on the CPU. With an NVIDIA GPU and its Container Toolkit, run sh node/docker/up.sh instead: it picks vLLM and sizes the model to the card.",
      };
    case "cloud":
      return {
        code: `docker run -d --name cusp-node --gpus all --restart unless-stopped \\
  -v cusp-data:/data -p 127.0.0.1:8080:8080 \\
  -e CUSP_PROVIDER=<your wallet address> \\
  -e VLLM_MODEL=${CLOUD_MODEL.id} \\
  -e VLLM_REVISION=${CLOUD_MODEL.revision} \\
  ${GPU_IMAGE}`,
        note: "One container runs vLLM and cusp-node, for Runpod, Vast.ai, Akash or Kubernetes. Put a persistent disk on /data: it holds the receipt key.",
      };
  }
}

type NodeStatus = {
  connected: boolean;
  status: string | null;
  provider: string | null;
  endpoints: { model: string; status?: string; connected?: boolean }[];
};

/** Online if the node's socket is up, or the directory lists one of its endpoints as connected (house nodes). */
const online = (n: NodeStatus) => n.connected || n.endpoints.some((e) => e.connected);

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={styles.copy}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard unavailable */
        }
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

const kinds = [
  { kind: "apple", label: "Mac", detail: "Apple silicon", first: "apple-16" },
  {
    kind: "nvidia",
    label: "NVIDIA GPU",
    detail: "Linux or Windows WSL",
    first: "nvidia-24",
  },
  { kind: "cpu", label: "No GPU", detail: "CPU only, slow", first: "cpu-32" },
] as const;

/** "Mac, Apple silicon, 32 to 48 GB" -> "32 to 48 GB"; "NVIDIA GPU, 24 GB (RTX 3090, 4090, L4)" -> "24 GB · RTX 3090, 4090, L4". */
const memLabel = (label: string) => {
  const m = label.match(/(\d[\d to]*GB(?: RAM)?(?: or more)?)(?: \((.+)\))?/);
  return m ? (m[2] ? `${m[1]} · ${m[2]}` : m[1]!) : label;
};

const usd = (v: number) => `$${v.toFixed(v < 1 ? 3 : 2)}`;

export function NodeSetup() {
  const ref = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const [opened, setOpened] = useState(false);
  const [step, setStep] = useState(0);
  const [machine, setMachine] = useState(
    MACHINE_PRESETS.find((p) => p.key === "apple-16")!,
  );
  const [seen, setSeen] = useState<string | null>(null);
  const [platform, setPlatform] = useState<Platform>("macos");
  const [prices, setPrices] = useState<Record<string, number | null>>({});
  const [signer, setSigner] = useState("");
  const [node, setNode] = useState<NodeStatus | null>(null);
  const [nodeError, setNodeError] = useState(false);

  const open = useCallback(() => {
    const d = ref.current;
    if (d && !d.open) {
      setOpened(true);
      d.showModal();
      titleRef.current?.focus();
    }
  }, []);

  const close = useCallback(() => {
    ref.current?.close();
  }, []);

  // Open on #node-setup (links anywhere on the site), and on first open guess the hardware from the browser.
  useEffect(() => {
    const check = () => {
      if (window.location.hash === HASH) open();
    };
    // Next's <Link> changes the URL with pushState, which fires no hashchange, so catch the clicks themselves.
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (
        !a ||
        !a.getAttribute("href")?.endsWith(HASH) ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey
      )
        return;
      e.preventDefault();
      // Safari does not focus a clicked link; the dialog hands focus back to whatever had it.
      (a as HTMLElement).focus({ preventScroll: true });
      open();
    };
    check();
    window.addEventListener("hashchange", check);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("hashchange", check);
      document.removeEventListener("click", onClick, true);
    };
  }, [open]);

  useEffect(() => {
    if (!opened) return;
    try {
      const gl = document.createElement("canvas").getContext("webgl");
      const ext = gl?.getExtension("WEBGL_debug_renderer_info");
      const renderer =
        gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : null;
      const key = guessMachine({ renderer, platform: navigator.platform });
      const preset = MACHINE_PRESETS.find((p) => p.key === key);
      if (preset && renderer) {
        setMachine(preset);
        const name = renderer.match(
          /(Apple M\d+(?: (?:Pro|Max|Ultra))?|NVIDIA [^,()]+|AMD [^,()]+)/,
        );
        setSeen(name ? name[1]!.replace(/ Direct3D.*$/, "").trim() : null);
        setPlatform(preset.machine.kind === "apple" ? "macos" : "linux");
      }
    } catch {
      /* no WebGL: the person picks */
    }
  }, [opened]);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onClose = () => {
      if (window.location.hash === HASH)
        history.replaceState(
          null,
          "",
          window.location.pathname + window.location.search,
        );
    };
    d.addEventListener("close", onClose);
    return () => d.removeEventListener("close", onClose);
  }, []);

  // Today's lowest provider price per model (the provider's own price, before CUSP's fees).
  useEffect(() => {
    if (!opened) return;
    let alive = true;
    for (const b of BUILDS) {
      fetch(`${apiBase}/v1/models/${b.id}/endpoints`)
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (
            j: {
              data: { pricing: { provider_completion: string } | null }[];
            } | null,
          ) => {
            if (!alive || !j) return;
            const ps = j.data
              .map((e) =>
                e.pricing ? Number(e.pricing.provider_completion) : NaN,
              )
              .filter((n) => Number.isFinite(n));
            setPrices((p) => ({
              ...p,
              [b.id]: ps.length ? Math.min(...ps) : null,
            }));
          },
        )
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
  }, [opened]);

  // Live connection chip: poll the node's status once a receipt key is entered.
  useEffect(() => {
    const key = signer.trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(key)) {
      setNode(null);
      setNodeError(false);
      return;
    }
    let alive = true;
    const load = () =>
      fetch(`${apiBase}/v1/node/status?signer=${key}`)
        .then((r) =>
          r.ok ? r.json() : Promise.reject(new Error(String(r.status))),
        )
        .then((j: NodeStatus) => {
          if (alive) {
            setNode(j);
            setNodeError(false);
          }
        })
        .catch(() => {
          if (alive) setNodeError(true);
        });
    load();
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [signer]);

  // The native dialog makes the page inert but lets Tab step out through the document; wrap it inside instead.
  const wrapTab = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key !== "Tab") return;
    const stops = [
      ...e.currentTarget.querySelectorAll<HTMLElement>("a[href], button, input"),
    ].filter((el) => el.tabIndex >= 0);
    const first = stops[0];
    const last = stops[stops.length - 1];
    const at = document.activeElement;
    if (e.shiftKey ? at === first || at === titleRef.current : at === last) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  };

  const q = useMemo(() => qualify(machine.machine), [machine]);
  const install = installFor(platform);

  const chip = !signer.trim()
    ? null
    : nodeError
      ? { tone: "bad", text: "Could not reach the API" }
      : !node
        ? { tone: "wait", text: "Checking…" }
        : online(node)
          ? {
              tone: "ok",
              text: `Connected · ${node.status ?? node.endpoints.find((e) => e.status)?.status ?? "unregistered"}${
                node.endpoints.length ? ` · ${[...new Set(node.endpoints.map((e) => e.model))].join(", ")}` : ""
              }`,
            }
          : { tone: "wait", text: "Not connected yet: waiting for your node" };

  const stepTitles = ["Check your hardware", "Install", "Connect and register"];

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      onClick={(e) => e.target === ref.current && close()}
      onKeyDown={wrapTab}
    >
      <div className={styles.panel}>
        <header className={styles.head}>
          <div>
            <p className={styles.eyebrow}>[ run a node ]</p>
            <h2
              id={titleId}
              ref={titleRef}
              className={styles.title}
              tabIndex={-1}
            >
              Put your hardware on CUSP
            </h2>
          </div>
          <button
            type="button"
            className={styles.close}
            onClick={close}
            aria-label="Close"
          >
            ×
          </button>
        </header>

        <ol className={styles.stepper}>
          {stepTitles.map((t, i) => (
            <li key={t}>
              <button
                type="button"
                className={styles.stepBtn}
                aria-current={step === i ? "step" : undefined}
                data-done={i < step || undefined}
                onClick={() => setStep(i)}
              >
                <span className={styles.stepNum}>
                  {i < step ? "✓" : i + 1}
                </span>
                <span>{t}</span>
              </button>
            </li>
          ))}
        </ol>

        <div className={styles.body}>
          <p className={styles.stepTitle}>
            Step {step + 1} of 3 · {stepTitles[step]}
          </p>
          {step === 0 ? (
            <section aria-label={stepTitles[0]}>
              <p className={styles.lead}>
                {seen ? (
                  <>
                    This browser reports <strong>{seen}</strong>. Browsers
                    cannot read memory size, so check the selection.
                  </>
                ) : (
                  "Pick the machine the node will run on."
                )}
              </p>
              <div
                className={styles.kinds}
                role="radiogroup"
                aria-label="Machine type"
              >
                {kinds.map((k) => (
                  <button
                    key={k.kind}
                    type="button"
                    role="radio"
                    aria-checked={machine.machine.kind === k.kind}
                    className={styles.kind}
                    onClick={() =>
                      setMachine(
                        MACHINE_PRESETS.find((p) => p.key === k.first)!,
                      )
                    }
                  >
                    <span className={styles.tierLabel}>{k.label}</span>
                    <span className={styles.tierDetail}>{k.detail}</span>
                  </button>
                ))}
              </div>
              <div
                className={styles.mems}
                role="radiogroup"
                aria-label="Memory"
              >
                {MACHINE_PRESETS.filter(
                  (p) => p.machine.kind === machine.machine.kind,
                ).map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    role="radio"
                    aria-checked={machine.key === p.key}
                    className={styles.mem}
                    onClick={() => setMachine(p)}
                    title={p.label}
                  >
                    {memLabel(p.label)}
                  </button>
                ))}
              </div>
              <div
                className={styles.fitBox}
                data-ok={q.qualifies || undefined}
              >
                <p className={styles.fitHead}>
                  <span className={styles.verdict}>
                    {q.qualifies ? "Qualifies" : "Not yet"}
                  </span>
                  {q.why}
                </p>
                {q.fits.length ? (
                  <div className={styles.tableWrap}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>Model it can serve</th>
                          <th>Engine</th>
                          <th>Lowest provider price today</th>
                        </tr>
                      </thead>
                      <tbody>
                        {q.fits.map((f) => {
                          const p = prices[f.id];
                          return (
                            <tr key={f.id}>
                              <td>{f.label}</td>
                              <td>
                                {f.engine === "vllm" ? "vLLM" : "Ollama"} ·{" "}
                                {f.quantization}
                              </td>
                              <td>
                                {p === undefined
                                  ? "…"
                                  : p === null
                                    ? "No live offer yet: you set it"
                                    : `${usd(p)} per 1M output`}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : null}
                <p className={styles.small}>
                  Illustrative only: a node earns its own posted price for
                  each token it serves, paid after every response. Traffic
                  depends on your price and score, so CUSP does not promise an
                  amount.
                </p>
              </div>
            </section>
          ) : null}

          {step === 1 ? (
            <section aria-label={stepTitles[1]}>
              <div
                className={styles.tabs}
                role="tablist"
                aria-label="Platform"
              >
                {platforms.map((p, i) => (
                  <button
                    key={p.id}
                    type="button"
                    role="tab"
                    aria-selected={platform === p.id}
                    tabIndex={platform === p.id ? 0 : -1}
                    className={styles.tab}
                    onClick={() => setPlatform(p.id)}
                    onKeyDown={(e) => {
                      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft")
                        return;
                      const next =
                        platforms[
                          (i +
                            (e.key === "ArrowRight"
                              ? 1
                              : platforms.length - 1)) %
                            platforms.length
                        ]!;
                      setPlatform(next.id);
                      (
                        e.currentTarget.parentElement?.querySelectorAll(
                          "button",
                        )[platforms.indexOf(next)] as
                          HTMLButtonElement | undefined
                      )?.focus();
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div
                className={styles.codeBox}
                role="tabpanel"
                aria-label={platforms.find((p) => p.id === platform)!.label}
              >
                <div className={styles.codeBar}>
                  <span>Terminal</span>
                  <CopyButton text={install.code} />
                </div>
                <pre className={styles.code}>
                  <code>{install.code}</code>
                </pre>
              </div>
              <p className={styles.small}>{install.note}</p>
              <p className={styles.small}>
                The node dials out to the gateway over one WebSocket: no open
                port, domain or tunnel.
                {platform === "macos" || platform === "linux" ? (
                  <>
                    {" "}
                    Read the{" "}
                    <a
                      className={styles.link}
                      href={INSTALL_SOURCE}
                      target="_blank"
                      rel="noreferrer"
                    >
                      installer script
                    </a>{" "}
                    before you run it.
                  </>
                ) : null}
              </p>
            </section>
          ) : null}

          {step === 2 ? (
            <section aria-label={stepTitles[2]} className={styles.connect}>
              <div className={styles.watch}>
                <label className={styles.field}>
                  <span>
                    Is your node online? Paste its receipt key to watch it
                    connect
                  </span>
                  <input
                    className={styles.input}
                    value={signer}
                    onChange={(e) => setSigner(e.target.value)}
                    placeholder="Receipt key (base58), from cusp-node status"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
                {chip ? (
                  <p
                    className={`${styles.chip} ${styles[chip.tone]}`}
                    role="status"
                    aria-live="polite"
                  >
                    {chip.text}
                  </p>
                ) : null}
              </div>
              <ol className={styles.checklist}>
                <li>
                  <strong>Your wallet is the provider.</strong> Link it by
                  address, so its key never sits on the node:
                  <div className={styles.codeBox}>
                    <div className={styles.codeBar}>
                      <span>Terminal</span>
                      <CopyButton text="cusp-node login --pubkey <your wallet address>" />
                    </div>
                    <pre className={styles.code}>
                      <code>
                        cusp-node login --pubkey &lt;your wallet address&gt;
                      </code>
                    </pre>
                  </div>
                </li>
                <li>
                  <strong>The receipt key stays on the node.</strong> The
                  installer created it;{" "}
                  <code className={styles.inline}>cusp-node status</code>{" "}
                  prints it. It signs every receipt.
                </li>
                <li>
                  <strong>Stake, models and prices.</strong> One command posts
                  a 10 USDC stake, registers the receipt key and posts an
                  offer for each model the node serves, at your prices per 1M
                  input and output tokens. With a wallet linked by address, it
                  prints the transactions for your wallet to sign.
                  <div className={styles.codeBox}>
                    <div className={styles.codeBar}>
                      <span>Terminal · example prices</span>
                      <CopyButton text={REGISTER} />
                    </div>
                    <pre className={styles.code}>
                      <code>{REGISTER}</code>
                    </pre>
                  </div>
                </li>
              </ol>
              <div className={styles.console}>
                <div>
                  <p className={styles.fitHead}>
                    Connect your wallet in the provider console
                  </p>
                  <p className={styles.small}>
                    It shows your nodes, their checks, and what each response
                    earned.
                  </p>
                </div>
                <Link
                  href="/app/provider"
                  className={styles.primaryLink}
                  onClick={close}
                >
                  Open provider console
                </Link>
              </div>
            </section>
          ) : null}
        </div>

        <div className={styles.more}>
          <p className={styles.small}>Deciding first? See what a node earns.</p>
          <Link href="/providers" className={styles.primaryLink} onClick={close}>
            See earnings, payouts and setup guide
          </Link>
        </div>

        <footer className={styles.foot}>
          <span className={styles.footLinks}>
            <Link
              href="/docs/run-a-node"
              className={styles.link}
              onClick={close}
            >
              Run a node docs
            </Link>
            <Link
              href="/docs/run-a-node#troubleshooting"
              className={styles.link}
              onClick={close}
            >
              Troubleshooting
            </Link>
          </span>
          <span className={styles.nav}>
            {step > 0 ? (
              <button
                type="button"
                className={styles.secondary}
                onClick={() => setStep(step - 1)}
              >
                Back
              </button>
            ) : null}
            {step < 2 ? (
              <button
                type="button"
                className={styles.primary}
                onClick={() => setStep(step + 1)}
              >
                Next: {stepTitles[step + 1]}
              </button>
            ) : (
              <button
                type="button"
                className={styles.primary}
                onClick={close}
              >
                Done
              </button>
            )}
          </span>
        </footer>
      </div>
    </dialog>
  );
}
