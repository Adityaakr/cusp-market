/**
 * Run a node: the provider's case on the home page, short. What it earns (live prices), where a node can run, the path
 * from connected to paid, and three ways to start. /providers has the full version and shares every component here
 * (components/providers); "Start serving" opens the setup dialog.
 */
import Link from "next/link";
import { Appear } from "@/components/ui/Appear";
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { EarningsCalc } from "@/components/providers/EarningsCalc";
import { Hardware } from "@/components/providers/Hardware";
import { LiveTotals } from "@/components/providers/LiveMarket";
import { NodePath } from "@/components/providers/NodePath";
import { SetupWays } from "@/components/providers/SetupWays";
import { sectionIds } from "@/lib/site";
import { NodeSetup } from "./node/NodeSetup";
import { SectionFrame, sectionFrameInner } from "./product/SectionFrame";
import examplesStyles from "./product/Examples.module.css";
import styles from "./node/RunANode.module.css";

export function RunANode() {
  return (
    <Section id={sectionIds.node} label="Run a node" innerClassName={sectionFrameInner}>
      <SectionFrame />
      <div className={examplesStyles.content}>
        <SectionHeader
          eyebrow="run a node"
          title={
            <>
              Anyone can serve. <br />
              No listing process.
            </>
          }
          description={
            <>
              Put a Mac or a GPU to work on open models.
              <br className={examplesStyles.br} /> You set the price per token, and you keep all of it.
            </>
          }
        />
        <NodeSetup />

        <div className={styles.stack}>
          <Appear y={40} className={styles.block}>
            <h3 className="t-title-24">What you earn</h3>
            <EarningsCalc />
          </Appear>
          <div className={styles.block}>
            <h3 className="t-title-24">Where it runs</h3>
            <Hardware />
          </div>
          <div className={styles.block}>
            <h3 className="t-title-24">From connected to paid</h3>
            <NodePath />
          </div>
          <div className={styles.block}>
            <h3 className="t-title-24">Three ways to start</h3>
            <SetupWays />
          </div>
          <div className={styles.block}>
            <div className={styles.row}>
              <h3 className="t-title-24">The network now</h3>
              <Link href="/providers" className={styles.more}>
                Everything for providers
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M3 8h9.5M8.5 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" />
                </svg>
              </Link>
            </div>
            <LiveTotals />
          </div>
        </div>
      </div>
    </Section>
  );
}
