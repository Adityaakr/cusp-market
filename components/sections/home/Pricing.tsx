"use client";

/**
 * Pricing (anchor #pricing): the provider's own price, plus 2% for CUSP and 1% for the model's developers
 * (docs/spec.md section 3: fee_bps 200, dev_share_bps 100). The worked example takes the leading live endpoint's
 * posted price and a token count the reader sets.
 */
import { useState } from "react";
import { sectionIds } from "@/lib/site";
import { SectionHead } from "./SectionHead";
import { useGateway } from "./useGateway";
import shell from "./shell.module.css";
import styles from "./Pricing.module.css";

const AMOUNTS = [1, 10, 100, 1000];

export function Pricing() {
  const live = useGateway();
  const lead = [...live.endpoints].filter((e) => e.connected && e.providerOut !== null).sort((a, b) => (b.scoreBps ?? 0) - (a.scoreBps ?? 0))[0];
  const price = lead?.providerOut ?? 0.2;
  const [m, setM] = useState(10);
  const provider = price * m;
  const fee = provider * 0.02;
  const dev = provider * 0.01;
  const usd = (n: number) => `$${n < 1 ? n.toFixed(4) : n.toFixed(2)}`;

  return (
    <section className={shell.section} id={sectionIds.pricing} aria-labelledby="pricing-title">
      <div className={shell.container}>
        <SectionHead
          id="pricing-title"
          split="S07"
          label="Pricing"
          title="The provider’s price, plus 3%"
          lede="Each provider posts its own price per 1M tokens on chain. CUSP adds 2% and the model’s developers 1%, paid by the buyer in USDC. A failed or empty answer costs nothing."
        />
        <div className={styles.grid}>
          <ul className={styles.parts}>
            <li>
              <span className={styles.share}>100%</span>
              <h3>The provider’s price</h3>
              <p>Set by each provider per model and posted on chain. The gateway bills at the posted version; a node cannot quote its own.</p>
            </li>
            <li>
              <span className={styles.share}>+2%</span>
              <h3>CUSP</h3>
              <p>Added on top of the provider’s price. Runs the gateway, routing, checks and settlement.</p>
            </li>
            <li>
              <span className={styles.share}>+1%</span>
              <h3>The model’s developers</h3>
              <p>Accrues to a vault on Solana keyed by the model’s weights, from the first request. Developers claim it, and may add a royalty of up to 10%.</p>
            </li>
          </ul>
          <div className={styles.example}>
            <p className={styles.exLabel}>Worked example</p>
            <p className={styles.exLine}>
              {m.toLocaleString("en-US")}M output tokens of <code>{lead?.model ?? "openai/gpt-oss-20b"}</code> at the provider’s ${price.toFixed(2)} per 1M
            </p>
            <div className={styles.amounts} role="radiogroup" aria-label="Output tokens">
              {AMOUNTS.map((a) => (
                <button key={a} type="button" role="radio" aria-checked={a === m} onClick={() => setM(a)}>
                  {a.toLocaleString("en-US")}M
                </button>
              ))}
            </div>
            <dl className={styles.sum}>
              <div>
                <dt>To the provider</dt>
                <dd>{usd(provider)}</dd>
              </div>
              <div>
                <dt>CUSP, 2%</dt>
                <dd>{usd(fee)}</dd>
              </div>
              <div>
                <dt>Developers’ vault, 1%</dt>
                <dd>{usd(dev)}</dd>
              </div>
              <div className={styles.total}>
                <dt>You pay</dt>
                <dd>{usd(provider + fee + dev)}</dd>
              </div>
            </dl>
            <p className={styles.exNote}>{lead ? `Price from ${lead.name}’s live listing.` : "Typical price until the live listing loads."} New accounts start with credits.</p>
          </div>
        </div>
      </div>
    </section>
  );
}
