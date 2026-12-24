/**
 * Results (template section eoxLm0WIX): one bordered card row, a small rounded bracket
 * in every cell corner.
 * Left: a white case card (logo, title, body, note, Main Button).
 * Right: a title row with a pixel icon and toolbar, two animated stat cells, and a
 * bottom cell with a slow ticker of figure tiles.
 * Every number is an illustrative day of traffic priced with the devnet fee constants in
 * docs/spec.md section 3 (CUSP fee 2%, developer share 1%), labelled as such; the provider
 * prices are examples, not quotes or customer results.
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
    label: "Share to providers",
    to: 97,
    decimals: 0,
    body: "$18.00 of the $18.54 goes to the providers that served it, as vouchers they settle whenever they like.",
  },
  {
    label: "Secret audit sample",
    to: 2,
    decimals: 0,
    body: "On re-executed endpoints, about 2% of real requests are re-scored on a reference GPU. Providers cannot tell which.",
  },
];

const figures = [
  { value: "$18.54", label: "buyer pays" },
  { value: "$10", label: "input" },
  { value: "$8", label: "output" },
  { value: "$18", label: "providers" },
  { value: "$0.36", label: "CUSP fee" },
  { value: "$0.18", label: "developers" },
  { value: "$0", label: "failed calls" },
  { value: "1h", label: "anchor" },
];

export function Results() {
  return (
    <Section id={sectionIds.results} label="Results" className={styles.section} innerClassName={sectionFrameInner}>
      <SectionFrame />
      <div className={styles.content}>
        <SectionHeader
          eyebrow="results"
          title="One day of traffic, priced"
          description={
            <>
              Illustrative provider prices with CUSP’s fees:
              <br className={styles.br} /> 100M input and 20M output tokens of one open-weight model.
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
                <h3 className="t-title-24">A team’s Tuesday</h3>
                <p className="t-body-14">
                  Sends 100M input and 20M output tokens of Qwen3 8B through CUSP with the SDK it already used, routed to
                  the cheapest endpoint at the audited tier, at $0.10 and $0.40 per 1M.
                </p>
                <p className="t-body-12">Every response carries its own receipt. Failed or empty completions are not billed.</p>
                <div className={styles.caseButton}>
                  <Button href="/docs/quickstart">Quickstart</Button>
                </div>
              </div>
            </article>
          </div>

          <div className={styles.detail}>
            <div className={styles.topRow}>
              <CornerBrackets />
              <PixelIcon name={4} size={32} color={pixelTone.violet} className={styles.topIcon} />
              <div className={styles.topText}>
                <h3 className="t-title-20">Price shown per endpoint</h3>
                <p className="t-body-12">Provider price, plus 2% to CUSP, plus 1% to the model’s developers, plus any royalty they set.</p>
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

            <div className={styles.devShare}>
              <CornerBrackets />
              <div className={styles.topText}>
                <h3 className="t-title-20">Developer share: 1% of spend</h3>
                <p className="t-body-12">
                  $0.18 accrues to the model’s vault on chain, for whoever commits its signed cusp.json.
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
