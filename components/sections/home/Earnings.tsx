"use client";

/**
 * Run a node (anchor #run-a-node): an earnings estimate for a node, the steps from install to payout, and the setup
 * dialog. The estimate starts from the leading live endpoint's own price and decode speed, and the operator moves the
 * price, the speed and how busy the node is. It is arithmetic on those three numbers, labelled as an estimate: what a
 * node earns depends on the requests the router sends it.
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useGateway } from "./useGateway";
import styles from "./Earnings.module.css";

const steps: { title: string; body: string; status: string }[] = [
  { title: "Install", body: "One command installs cusp-node beside vLLM, SGLang, llama.cpp, Ollama or MLX. It dials out to the gateway: no domain, no open port.", status: "Available" },
  { title: "Stake and post prices", body: "One transaction registers your provider with a stake and its receipt keys; one more posts each model’s price per 1M tokens. The chain is the price list.", status: "Available" },
  { title: "Admission", body: "Health, streaming, canaries against the reference band, token-count parity and a throughput run. Pass and you start on probation.", status: "Being built" },
  { title: "Paid after every response", body: "When a response passes the receipt checks, the gateway signs your next cumulative voucher. Settle on chain whenever you like.", status: "Being built" },
];

const usd = (n: number) => (n >= 100 ? `$${Math.round(n).toLocaleString("en-US")}` : `$${n.toFixed(2)}`);

export function Earnings() {
  const live = useGateway();
  const lead = [...live.endpoints].filter((e) => e.connected && e.providerOut !== null).sort((a, b) => (b.scoreBps ?? 0) - (a.scoreBps ?? 0))[0];
  const [price, setPrice] = useState(0.2);
  const [tps, setTps] = useState(180);
  const [busy, setBusy] = useState(20);
  const [seeded, setSeeded] = useState(false);

  useEffect(() => {
    if (seeded || !lead) return;
    if (lead.providerOut) setPrice(Math.round(lead.providerOut * 100) / 100);
    if (lead.tps) setTps(Math.round(lead.tps / 10) * 10);
    setSeeded(true);
  }, [lead, seeded]);

  const tokensDay = tps * 86400 * (busy / 100);
  const day = (tokensDay / 1e6) * price;
  const buyerDay = day * 1.03;

  return (
    <div className={styles.wrap}>
      <div className={styles.calc}>
        <div className={styles.inputs}>
          <Slider label="Your price, per 1M output tokens" value={price} min={0.02} max={2} step={0.01} format={(v) => `$${v.toFixed(2)}`} onChange={setPrice} />
          <Slider label="Decode speed" value={tps} min={10} max={600} step={10} format={(v) => `${v} tokens/s`} onChange={setTps} />
          <Slider label="Busy, share of the day" value={busy} min={1} max={100} step={1} format={(v) => `${v}%`} onChange={setBusy} />
          <p className={styles.seed}>
            {lead
              ? `Starts from the live leader, ${lead.name} on ${lead.model}: $${lead.providerOut?.toFixed(2)} per 1M, ${Math.round(lead.tps ?? 0)} tokens/s.`
              : "Starts from typical values until the live listing loads."}
          </p>
        </div>
        <div className={styles.result} aria-live="polite">
          <p className={styles.resultLabel}>Estimated payout to you</p>
          <p className={styles.big}>
            {usd(day * 30)}
            <small>per month</small>
          </p>
          <dl className={styles.rows}>
            <div>
              <dt>Per day</dt>
              <dd>{usd(day)}</dd>
            </div>
            <div>
              <dt>Tokens per day</dt>
              <dd>{(tokensDay / 1e6).toFixed(1)}M</dd>
            </div>
            <div>
              <dt>Buyers pay, with 3% fees</dt>
              <dd>{usd(buyerDay)}</dd>
            </div>
          </dl>
          <div className={styles.splitBar} aria-hidden="true">
            <span style={{ flexGrow: 100 }}>You 97.1%</span>
            <span style={{ flexGrow: 1.94 }} />
            <span style={{ flexGrow: 0.97 }} />
          </div>
          <p className={styles.small}>
            You keep your whole posted price; CUSP’s 2% and the developers’ 1% are added on top for the buyer. An estimate:
            earnings follow the requests the router sends you.
          </p>
          <Button href="/#node-setup" variant="primary" arrow width="full">
            Set up a node
          </Button>
        </div>
      </div>

      <ol className={styles.steps}>
        {steps.map((s, i) => (
          <li key={s.title}>
            <span className={styles.stepNo}>{String(i + 1).padStart(2, "0")}</span>
            <h3>{s.title}</h3>
            <p>{s.body}</p>
            <span className={styles.status} data-live={s.status === "Available" || undefined}>
              {s.status}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <label className={styles.slider}>
      <span className={styles.sliderHead}>
        <span>{label}</span>
        <output>{format(value)}</output>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ ["--pct" as string]: `${pct}%` }}
      />
    </label>
  );
}
