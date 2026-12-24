"use client";

/**
 * "What you earn": a calculator over real prices. It opens on the lowest live offer for the chosen model (GET
 * /v1/models/{id}/endpoints, the provider's own price) and says so; a model nobody offers now opens on the docs'
 * example price and says that. Tokens a day and the machine's cost are the person's to set. The arithmetic is
 * lib/cusp/earnings.ts; the slip shows every line of it.
 */
import { useEffect, useId, useState } from "react";
import { useGateway } from "@/components/sections/home/useGateway";
import { EXAMPLE_PRICE, TOKEN_STOPS, earnings, lowestOffer, tokens, usdc } from "@/lib/cusp/earnings";
import { BUILDS } from "@/lib/cusp/hardware";
import styles from "./EarningsCalc.module.css";

const price = (n: number) => n.toFixed(n > 0 && n < 0.1 ? 3 : 2);
const read = (s: string) => (s.trim() === "" ? 0 : Number(s.replace(",", ".")));

function TokenSlider({ label, at, onChange }: { label: string; at: number; onChange: (i: number) => void }) {
  const id = useId();
  const value = TOKEN_STOPS[at]!;
  return (
    <div className={styles.field}>
      <div className={styles.fieldHead}>
        <label htmlFor={id}>{label}</label>
        <span className={styles.figure}>{tokens(value)}</span>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={TOKEN_STOPS.length - 1}
        step={1}
        value={at}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-valuetext={`${value.toLocaleString("en-US")} tokens`}
        className={styles.range}
        style={{ ["--at" as string]: `${(at / (TOKEN_STOPS.length - 1)) * 100}%` }}
      />
    </div>
  );
}

function Money({ label, unit, value, onChange, placeholder }: { label: string; unit: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.moneyLabel}>
        {label}
      </label>
      <div className={styles.money}>
        <input id={id} inputMode="decimal" autoComplete="off" value={value} placeholder={placeholder} onChange={(e) => /^\d*[.,]?\d*$/.test(e.target.value) && onChange(e.target.value)} />
        <span aria-hidden="true">{unit}</span>
      </div>
    </div>
  );
}

export function EarningsCalc() {
  const live = useGateway();
  const [model, setModel] = useState("openai/gpt-oss-20b");
  const [edited, setEdited] = useState(false);
  const [priceIn, setPriceIn] = useState(price(EXAMPLE_PRICE.in));
  const [priceOut, setPriceOut] = useState(price(EXAMPLE_PRICE.out));
  const [inAt, setInAt] = useState(TOKEN_STOPS.indexOf(20e6));
  const [outAt, setOutAt] = useState(TOKEN_STOPS.indexOf(5e6));
  const [cost, setCost] = useState("");

  const offer = lowestOffer(live.endpoints, model);
  const offerIn = offer?.providerIn ?? EXAMPLE_PRICE.in;
  const offerOut = offer?.providerOut ?? EXAMPLE_PRICE.out;
  useEffect(() => {
    if (edited) return;
    setPriceIn(price(offerIn));
    setPriceOut(price(offerOut));
  }, [edited, offerIn, offerOut]);

  const label = BUILDS.find((b) => b.id === model)!.label;
  const tokensIn = TOKEN_STOPS[inAt]!;
  const tokensOut = TOKEN_STOPS[outAt]!;
  const pIn = read(priceIn);
  const pOut = read(priceOut);
  const e = earnings({ tokensIn, tokensOut, priceIn: pIn, priceOut: pOut, costPerHour: read(cost) });

  const source =
    live.state === "loading"
      ? "Reading live offers…"
      : live.state === "error"
        ? "Live offers could not be read, so these are example prices."
        : offer
          ? `Lowest live offer for ${label}: ${price(offer.providerIn)} in, ${price(offer.providerOut)} out, by ${offer.name}.`
          : `No live offer for ${label} now. You would set the price; these are example prices.`;

  return (
    <div className={styles.calc}>
      <div className={styles.controls}>
        <fieldset className={styles.models}>
          <legend>Model you serve</legend>
          <div className={styles.modelRow}>
            {BUILDS.map((b) => (
              <label key={b.id} className={styles.model}>
                <input
                  type="radio"
                  name="calc-model"
                  value={b.id}
                  checked={b.id === model}
                  onChange={() => {
                    setModel(b.id);
                    setEdited(false);
                  }}
                />
                <span>{b.label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <div className={styles.pair}>
            <Money label="Your input price" unit="USDC / 1M" value={priceIn} onChange={(v) => (setEdited(true), setPriceIn(v))} />
            <Money label="Your output price" unit="USDC / 1M" value={priceOut} onChange={(v) => (setEdited(true), setPriceOut(v))} />
          </div>
          <p className={styles.source} aria-live="polite">
            {source}
            {edited ? (
              <>
                {" "}
                <button type="button" className={styles.reset} onClick={() => setEdited(false)}>
                  Reset prices
                </button>
              </>
            ) : null}
          </p>
        </div>

        <div className={styles.pair}>
          <TokenSlider label="Input tokens a day" at={inAt} onChange={setInAt} />
          <TokenSlider label="Output tokens a day" at={outAt} onChange={setOutAt} />
        </div>

        <Money label="Machine cost, if you rent it" unit="USD / hour" value={cost} onChange={setCost} placeholder="0.00" />
      </div>

      <div className={styles.slip}>
        <p className={styles.slipTitle}>One day at your price</p>
        <dl className={styles.lines}>
          <div>
            <dt>
              Input <span>{tokens(tokensIn)} × {price(pIn)}</span>
            </dt>
            <dd>{usdc(e.input)}</dd>
          </div>
          <div>
            <dt>
              Output <span>{tokens(tokensOut)} × {price(pOut)}</span>
            </dt>
            <dd>{usdc(e.output)}</dd>
          </div>
          <div>
            <dt>CUSP’s cut of your price</dt>
            <dd>0.00</dd>
          </div>
          {e.cost > 0 ? (
            <div>
              <dt>
                Machine <span>24 h × {price(read(cost))}</span>
              </dt>
              <dd>{usdc(-e.cost)}</dd>
            </div>
          ) : null}
          <div className={styles.sum}>
            <dt>{e.cost > 0 ? "Per day, after machine cost" : "Per day"}</dt>
            <dd>{usdc(e.day - e.cost)}</dd>
          </div>
        </dl>
        <p className={styles.total} aria-live="polite">
          <span>30 days like this</span>
          <b>
            {usdc(e.month)} <small>USDC</small>
          </b>
        </p>
        <p className={styles.note}>
          Needs about {Math.max(1, Math.round(e.outputPerSecond)).toLocaleString("en-US")} output tokens a second around the clock. Buyers pay 3% on top of your price: 2% to CUSP, 1% to the model’s developer. This multiplies your numbers; it is not a forecast. Traffic follows your price, your score and demand.
        </p>
      </div>
    </div>
  );
}
