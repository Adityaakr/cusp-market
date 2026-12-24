"use client";

/**
 * "Change one line, get a receipt": the agents section's lead card. Left, the three steps from an existing SDK call to
 * a checked answer, with the docs and machine-readable entry points. Right, a code window per client with the one
 * changed line marked, and under it the cusp object a response carries, drawn as a receipt. Under the left column's
 * links, the clients that work unchanged and three live network figures, so both columns end level. Provider, tier, engine,
 * first-token time and price come live from the gateway for the example model; ids and signatures are shortened.
 */
import { Button } from "@/components/ui/Button";
import { CodeWindow } from "@/components/ui/code/CodeWindow";
import { compact, useGateway } from "@/components/sections/home/useGateway";
import { apiBase } from "@/lib/site";
import { exampleModel, snippets } from "./snippets";
import styles from "./ChangeOneLine.module.css";

const steps = [
  { title: "Change the base URL", text: `Point the SDK, MCP client or Agent Kit you already use at ${apiBase.replace(/^https?:\/\//, "")}/v1.` },
  { title: "Send the request", text: "The same chat-completions call, for any open model. Add a provider object to route by price, speed or tier." },
  { title: "Read the signed receipt", text: "Every response carries a cusp object: who served it, the tier, the cost and a receipt signed by that node." },
];

/** Clients that work unchanged: what you set in each to reach CUSP. */
const worksWith: { name: string; how: string }[] = [
  { name: "TypeScript SDK", how: "baseURL" },
  { name: "Python SDK", how: "base_url" },
  { name: "Vercel AI SDK", how: "baseURL" },
  { name: "LangChain", how: "base_url" },
  { name: "Claude Code", how: "MCP" },
  { name: "Solana Agent Kit", how: "plugin" },
];

/** Example request size for the cost line: a short prompt and answer. */
const PROMPT = 14;
const COMPLETION = 120;

const short = (s: string, a = 4, b = 4) => (s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s);

export function ChangeOneLine() {
  const live = useGateway();
  const ep = live.endpoints
    .filter((e) => e.model === exampleModel && e.connected)
    .sort((a, b) => (a.priceOut ?? Infinity) - (b.priceOut ?? Infinity))[0];
  const costMicro =
    ep && ep.priceIn !== null && ep.priceOut !== null ? Math.max(1, Math.round(PROMPT * ep.priceIn + COMPLETION * ep.priceOut)) : null;
  const pending = live.state === "loading" ? "…" : "–";
  const ready = live.state === "ready";
  const stats = [
    { label: "Models live", unit: "", value: ready ? String(live.models.filter((m) => m.endpoints > 0).length) : pending },
    {
      label: `Median first token, ${live.firstToken?.short ?? "24h"}`,
      value: ready && live.firstToken ? String(live.firstToken.ms) : pending,
      unit: "ms",
    },
    // Every answered request carries a signed receipt: the same count as the home page's "requests served, all time".
    { label: "Signed receipts, all time", unit: "", value: ready && live.network ? compact(live.network.requestsServed) : pending },
  ];

  const rows: { k: string; v: string; live?: boolean }[] = [
    { k: "model", v: exampleModel },
    { k: "provider", v: ep ? `${short(ep.provider)} (${ep.name})` : pending, live: true },
    { k: "tier", v: ep ? ep.tier : pending, live: true },
    { k: "engine", v: ep ? `${ep.engine}, ${ep.quantization}` : pending, live: true },
    { k: "first token", v: ep?.ttftMs != null ? `${Math.round(ep.ttftMs)} ms` : pending, live: true },
    { k: "cost", v: costMicro !== null ? `${costMicro} µUSDC` : pending, live: true },
    { k: "manifestRoot", v: ep ? short(ep.manifestRoot, 6, 4) : pending, live: true },
    { k: "responseHash", v: "9f2c…a71e" },
    { k: "signature", v: "5e2a…c09b" },
  ];

  return (
    <div className={styles.card}>
      <div className={styles.left}>
        <div className={styles.head}>
          <h3 className={styles.title}>Change one line, get a receipt</h3>
          <p className={styles.lede}>
            Keep your SDK, your agent framework or your MCP client. Point it at CUSP, and every answer arrives with a receipt the
            agent can check before it trusts the result.
          </p>
        </div>
        <ol className={styles.steps}>
          {steps.map((s, i) => (
            <li key={s.title} className={styles.step}>
              <span className={styles.stepNo} aria-hidden="true">
                {i + 1}
              </span>
              <div>
                <p className={styles.stepTitle}>{s.title}</p>
                <p className={styles.stepText}>{s.text}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className={styles.actions}>
          <Button href="/docs/quickstart" variant="primary" arrow>
            Quickstart
          </Button>
          <Button href="/agents#developers" variant="secondary">
            Set up an agent
          </Button>
        </div>
        <ul className={styles.links} aria-label="Machine-readable entry points">
          <li>
            <a href="/llms.txt">llms.txt</a>
          </li>
          <li>
            <a href="/openapi.json">OpenAPI spec</a>
          </li>
          <li>
            <a href={`${apiBase}/v1/models`}>Model catalogue (JSON)</a>
          </li>
        </ul>

        <div className={styles.extra}>
          <div className={styles.works}>
            <p className={styles.miniLabel}>Works with, unchanged</p>
            <ul className={styles.worksGrid}>
              {worksWith.map((w) => (
                <li key={w.name}>
                  <span className={styles.worksName}>{w.name}</span>
                  <span className={styles.worksHow}>{w.how}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className={styles.stats}>
            <p className={styles.miniLabel}>
              <span>The network right now</span>
              <span className={ready ? styles.liveWord : styles.mutedWord}>{ready ? "Live" : live.state === "loading" ? "Reading" : "Unavailable"}</span>
            </p>
            <dl className={styles.statGrid}>
              {stats.map((s) => (
                <div key={s.label}>
                  <dt>{s.label}</dt>
                  <dd>
                    {s.value}
                    {s.unit && /\d/.test(s.value) ? <small>{s.unit}</small> : null}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </div>

      <div className={styles.right}>
        <CodeWindow samples={snippets} title="Ways to call CUSP" className={styles.code} />
        <figure className={styles.receipt} aria-label="The cusp object a response carries">
          <figcaption className={styles.receiptHead}>
            <span>Response: the cusp object</span>
            <span className={live.state === "ready" && ep ? styles.liveWord : styles.mutedWord}>
              {live.state === "ready" && ep ? "Live" : live.state === "loading" ? "Reading the gateway" : "Example"}
            </span>
          </figcaption>
          <dl className={styles.fields}>
            {rows.map((r) => (
              <div key={r.k} className={styles.field}>
                <dt>{r.k}</dt>
                <dd>{r.v}</dd>
              </div>
            ))}
          </dl>
          <p className={styles.receiptFoot}>
            Provider, tier, engine, first token and price are read live for {exampleModel}; cost is for {PROMPT} prompt and{" "}
            {COMPLETION} completion tokens. Hashes and the signature are shortened examples.
          </p>
        </figure>
      </div>
    </div>
  );
}
