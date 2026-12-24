/**
 * The home page's data sections, each a SectionHead over an interactive part: live results (S01), the receipt (S03)
 * and running a node (S04). The NodeSetup dialog mounts with the node section and opens on #node-setup anywhere.
 */
import { NodeSetup } from "@/components/sections/node/NodeSetup";
import { problem } from "@/components/sections/story/content";
import { sectionIds } from "@/lib/site";
import { Board } from "./Board";
import { Earnings } from "./Earnings";
import { Receipt } from "./Receipt";
import { SectionHead } from "./SectionHead";
import shell from "./shell.module.css";

export function LiveResults() {
  return (
    <section className={shell.section} id={sectionIds.results} aria-labelledby="results-title">
      <div className={shell.container}>
        <SectionHead
          id="results-title"
          split="S01"
          label="Live results"
          title="Every provider, ranked in the open"
          lede={`${problem.description} On CUSP every endpoint is listed with its price, speed, tier and score, and every answer names who served it.`}
        />
        <Board />
      </div>
    </section>
  );
}

export function Verification() {
  return (
    <section className={shell.section} id={sectionIds.verification} aria-labelledby="verification-title">
      <div className={shell.container}>
        <SectionHead
          id="verification-title"
          split="S03"
          label="Receipts"
          title="Every answer names the model that served it"
          lede="The node signs a receipt for each request: model, exact weights, quantization, engine, hashes and timings. Select a field to see what it records. Each tier says what it proves and, as plainly, what it does not."
        />
        <Receipt />
      </div>
    </section>
  );
}

export function RunANode() {
  return (
    <section className={`${shell.section} ${shell.band}`} id={sectionIds.node} aria-labelledby="node-title">
      <div className={shell.container}>
        <SectionHead
          id="node-title"
          split="S04"
          label="Run a node"
          title="Sell inference from your own hardware"
          lede="No listing process. Install the node next to the engine you already run, stake, post your prices on chain and pass admission. You are paid after every checked response."
        />
        <Earnings />
        <NodeSetup />
      </div>
    </section>
  );
}
