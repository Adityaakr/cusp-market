/**
 * "What you need": the four places a node can run, and (on /providers) every catalogue model against common machines.
 * Both come from the installer's own memory rules (lib/cusp/hardware.ts), so the page and `cusp-node quickstart`
 * agree. Cloud marks are one colour and name where `cusp-node cloud` can rent.
 */
import type { ReactNode } from "react";
import { CLOUD_PROVIDERS, MACHINE_PRESETS, modelFits } from "@/lib/cusp/hardware";
import { AppleMark, CloudMark, EngineMark, NvidiaMark } from "./marks";
import styles from "./Hardware.module.css";

const ways: { title: string; need: string; body: ReactNode; mark: ReactNode }[] = [
  { title: "Your Mac", need: "16 GB or more", body: "Any Apple silicon Mac, M1 or later. Runs on Ollama, which setup installs if you say yes.", mark: <AppleMark className={styles.apple} /> },
  { title: "Your NVIDIA GPU", need: "8 GB VRAM or more", body: "Linux, or Windows through WSL. With 12 GB or more, setup picks vLLM.", mark: <NvidiaMark className={styles.nvidia} /> },
  {
    title: "A rented cloud GPU",
    need: "Billed by the hour",
    body: (
      <span className={styles.clouds}>
        {CLOUD_PROVIDERS.map((p) => (
          <span key={p.id} role="img" aria-label={p.label} title={p.label} className={styles.cloud} style={{ ["--logo" as string]: `url(${p.logo})` }} />
        ))}
      </span>
    ),
    mark: <CloudMark className={styles.icon} />,
  },
  { title: "A model you already run", need: "Nothing to download", body: "vLLM, SGLang, llama.cpp, Ollama, LM Studio or MLX. cusp-node sits in front. A catalogue build is served as itself, any other model under your own name.", mark: <EngineMark className={styles.icon} /> },
];

export function Hardware() {
  return (
    <ul className={styles.ways}>
      {ways.map((w) => (
        <li key={w.title} className={styles.way}>
          <span className={styles.mark}>{w.mark}</span>
          <h3 className={styles.title}>{w.title}</h3>
          <p className={styles.need}>{w.need}</p>
          <div className={styles.body}>{w.body}</div>
        </li>
      ))}
    </ul>
  );
}

const columns: { key: string; label: string }[] = [
  { key: "apple-16", label: "16 GB" },
  { key: "apple-24", label: "24 GB" },
  { key: "apple-64", label: "64 GB" },
  { key: "nvidia-8", label: "8 GB" },
  { key: "nvidia-12", label: "12 GB" },
  { key: "nvidia-16", label: "16 GB" },
  { key: "nvidia-24", label: "24 GB" },
  { key: "nvidia-80", label: "80 GB" },
];

export function FitMatrix() {
  const machines = columns.map((c) => ({ ...c, kind: MACHINE_PRESETS.find((p) => p.key === c.key)!.machine.kind, fits: modelFits(MACHINE_PRESETS.find((p) => p.key === c.key)!.machine) }));
  const macs = machines.filter((m) => m.kind === "apple").length;
  return (
    <div className={styles.scroll} tabIndex={0} role="region" aria-label="Which models fit which machine">
      <table className={styles.table}>
        <caption className="sr-only">Catalogue models that fit each machine, by the installer’s memory rules</caption>
        <thead>
          <tr>
            <th rowSpan={2} scope="col">
              Model
            </th>
            <th colSpan={macs} scope="colgroup">
              Mac memory
            </th>
            <th colSpan={machines.length - macs} scope="colgroup">
              NVIDIA VRAM
            </th>
          </tr>
          <tr>
            {machines.map((m) => (
              <th key={m.key} scope="col" data-first={m.key === "nvidia-8" || m.key === "apple-16" || undefined}>
                {m.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {machines[0]!.fits.map((f, i) => (
            <tr key={f.id}>
              <th scope="row">{f.label}</th>
              {machines.map((m) => {
                const x = m.fits[i]!;
                return (
                  <td key={m.key} data-fits={x.fits || undefined} data-first={m.key === "nvidia-8" || m.key === "apple-16" || undefined}>
                    {x.fits ? (x.engine === "vllm" ? "vLLM" : "Ollama") : <span aria-label="Does not fit">–</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
