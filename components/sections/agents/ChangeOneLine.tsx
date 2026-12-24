"use client";

/**
 * "Change one line, get a receipt": the agents section's lead card. Left, the three steps from an existing SDK call to
 * a checked answer, with the docs and machine-readable entry points. Right, a code window per client with the one
 * changed line marked, and under it the cusp object a response carries, drawn as a receipt. Provider, tier, engine,
 * first-token time and price come live from the gateway for the example model; ids and signatures are shortened.
 */
import { Button } from "@/components/ui/Button";
import { CodeWindow } from "@/components/ui/code/CodeWindow";
import { useGateway } from "@/components/sections/home/useGateway";
import { apiBase } from "@/lib/site";
import { exampleModel, snippets } from "./snippets";
import styles from "./ChangeOneLine.module.css";

const steps = [
  { title: "Change the base URL", text: `Point the SDK, MCP client or Agent Kit you already use at ${apiBase.replace(/^https?:\/\//, "")}/v1.` },
  { title: "Send the request", text: "The same chat-completions call, for any open model. Add a provider object to route by price, speed or tier." },
  { title: "Read the signed receipt", text: "Every response carries a cusp object: who served it, the tier, the cost and a receipt signed by that node." },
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
          <Button href="/docs/agents" variant="primary" arrow>
            Agents docs
          </Button>
          <Button href="/docs/quickstart" variant="secondary">
            Quickstart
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
