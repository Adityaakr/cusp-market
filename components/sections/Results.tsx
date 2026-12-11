/**
 * Results (template section eoxLm0WIX): one bordered card row, a small rounded bracket
 * in every cell corner.
 * Left: a white case card (logo, title, body, note, Main Button).
 * Right: a title row with a pixel icon and toolbar, two animated stat cells, and a
 * bottom cell with a slow ticker of figure tiles.
 * Every number is the product doc's illustrative worked example (1,000M tokens cleared
 * at $0.30), labelled as such; none is a quote or a customer result. The example is
 * about using reserved capacity and what a missed delivery pays, never resale gains
 * (consumption-only marketing).
 */
import { LogoMark } from "@/components/layout/Logo";
import { Button } from "@/components/ui/Button";
import { CornerBrackets } from "@/components/ui/Card";
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { sectionIds } from "@/lib/site";
import { FigureTile } from "./product/mockups/Mockups";
import { Counter } from "./product/Counter";
import { PixelIcon, pixelTone } from "./product/PixelIcon";
import { SectionFrame, sectionFrameInner } from "./product/SectionFrame";
import { Ticker } from "./product/Ticker";
import styles from "./product/Results.module.css";

const stats = [
  {
    label: "Penalty on a miss",
    to: 50,
    decimals: 0,
    body: "Each undelivered token is refunded at the clearing price, and the bond pays half as much again.",
  },
  {
    label: "Advance at sale",
    to: 30,
    decimals: 0,
    body: "$90 of the $300 reaches the provider at sale. The other $210 waits in escrow for delivery.",
  },
];

const figures = [
  { value: "$300", label: "sale" },
  { value: "$90", label: "advance" },
  { value: "$210", label: "escrow" },
  { value: "$60", label: "bond" },
  { value: "$15", label: "CUSP fee" },
  { value: "$285", label: "provider net" },
  { value: "$30", label: "refund" },
  { value: "$15", label: "penalty" },
];

export function Results() {
  return (
    <Section id={sectionIds.results} label="Results" className={styles.section} innerClassName={sectionFrameInner}>
      <SectionFrame />
      <div className={styles.content}>
        <SectionHeader
          eyebrow="results"
          title="One block, worked through"
          description={
            <>
              Illustrative values from the CUSP product doc, not quotes:
              <br className={styles.br} /> 1,000M tokens of one open-weight model, one delivery month.
            </>
          }
          className={styles.header}
        />

        <div className={styles.cards}>
          <div className={styles.caseCol}>
            <CornerBrackets />
            <article className={styles.case}>
              <p className={styles.logo}>
                <LogoMark size={24} />
                <span>CUSP</span>
              </p>
              <div className={styles.caseText}>
                <h3 className="t-title-24">Buyer A’s January</h3>
                <p className="t-body-14">
                  Wins 600M tokens of January capacity at $0.30 per 1M, $180 paid once, and redeems them through the
                  gateway all month at the block’s minimum throughput.
                </p>
                <p className="t-body-12">The price is fixed for the month. What the provider fails to deliver comes back with a penalty.</p>
                <div className={styles.caseButton}>
                  <Button href="/contact-us">Get started</Button>
                </div>
              </div>
            </article>
          </div>

          <div className={styles.detail}>
            <div className={styles.topRow}>
              <CornerBrackets />
              <PixelIcon name={4} size={32} color={pixelTone.violet} className={styles.topIcon} />
              <div className={styles.topText}>
                <h3 className="t-title-20">One clearing price: $0.30</h3>
                <p className="t-body-12">Per 1M tokens, paid by every winning bid, checked with decimal precision.</p>
              </div>
              <div className={styles.toolbar} aria-hidden="true">
                <PixelIcon name={2} size={16} color={pixelTone.black} />
                <PixelIcon name={3} size={16} color={pixelTone.black} />
                <PixelIcon name={2} size={16} color={pixelTone.black} />
                <PixelIcon name={1} size={16} color={pixelTone.black} />
              </div>
            </div>

            <div className={styles.stats}>
              {stats.map((stat) => (
                <div key={stat.label} className={styles.stat}>
                  <CornerBrackets />
                  <div className={styles.statTop}>
                    <p className="t-metric-label">{stat.label}</p>
                    <Counter to={stat.to} decimals={stat.decimals} suffix="%" className={styles.counter} />
                  </div>
                  <p className={`t-body-14 ${styles.statBody}`}>{stat.body}</p>
                </div>
              ))}
            </div>

            <div className={styles.bond}>
              <CornerBrackets />
              <div className={styles.topText}>
                <h3 className="t-title-20">Bond: 20% of proceeds</h3>
                <p className="t-body-12">
                  A $60 USDC bond. Miss 100M tokens and holders get $30 from escrow plus a $15 penalty.
                </p>
              </div>
              <Ticker
                label="Figures from the worked example"
                className={styles.ticker}
                gap={16}
                speed={18}
                setWidth={figures.length * 70}
                items={figures.map((f) => ({
                  key: f.label,
                  node: (
                    <span className={styles.tile}>
                      <span className={styles.tileInner}>
                        <FigureTile value={f.value} label={f.label} />
                      </span>
                    </span>
                  ),
                }))}
              />
            </div>
          </div>
        </div>
      </div>
    </Section>
  );
}
