/**
 * /providers: the whole case for running a node, in the order a person decides. What it earns, what it needs, how it
 * works, three ways to start, the live offers, then the questions left.
 */
import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { inline } from "@/components/pages/DocPage";
import { DevVaults } from "./DevVaults";
import { EarningsCalc } from "./EarningsCalc";
import { FitMatrix, Hardware } from "./Hardware";
import { LiveOffers, LiveTotals } from "./LiveMarket";
import { NodePath } from "./NodePath";
import { SetupWays } from "./SetupWays";
import styles from "./ProvidersPage.module.css";

export const providerFaq: { q: string; a: string }[] = [
  { q: "What does CUSP take?", a: "Nothing from your price. Buyers pay 3% on top of it: 2% to CUSP and 1% to the model’s developer, plus any royalty a claimed model sets. See [Prices and payouts](/docs/provider-payouts)." },
  { q: "When am I paid?", a: "After each answer that passes its receipt checks, CUSP signs you a new voucher for your running total. Settle whenever you like to turn the latest voucher into USDC in your wallet; you pay the network fee. Failed and empty answers earn nothing." },
  { q: "What is the stake for, and can I get it back?", a: "It ties your prices and receipt keys to an identity that costs something to create. The minimum is 10 USDC. Unstake at any time; after a 7-day wait you withdraw it to your wallet." },
  { q: "Can I try it before I stake?", a: "Yes. A node can connect without registering, and the canary prompts run on it, so you see results first. Buyers’ traffic starts after you register, post a price and pass admission." },
  { q: "Do I have to keep my computer on?", a: "Only while you want to earn. Stop the node and it finishes the requests it has, then takes no more. Reliability is part of your score, so a node that drops out mid-answer gets less traffic than one that stops cleanly." },
  { q: "Does CUSP ever hold my wallet’s key?", a: "No. You link your wallet by its public address. The node makes its own receipt key, which signs receipts and stays on your machine." },
  { q: "Can I serve any model?", a: "Any chat model that runs on your machine, however slowly. A build the catalogue lists is served under the catalogue’s name. Anything else you publish under your own name with `cusp-node models publish`; buyers ask for it by that name, and every receipt carries the fingerprint of your file." },
  { q: "Can I see buyers’ prompts?", a: "Your engine has to read a prompt to answer it, so treat every request as private and keep no logs of it." },
];

function Section({ id, title, lede, children }: { id: string; title: string; lede: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className={styles.section} aria-labelledby={`${id}-title`}>
      <header className={styles.head}>
        <h2 id={`${id}-title`} className={styles.title}>
          {title}
        </h2>
        <p className={styles.lede}>{lede}</p>
      </header>
      {children}
    </section>
  );
}

export function ProvidersPage() {
  return (
    <div className={styles.page}>
      <LiveTotals />

      <Section id="earn" title="What you earn" lede="You set the price per token and receive all of it. Put in your own numbers.">
        <EarningsCalc />
      </Section>

      <Section id="need" title="What you need" lede="A machine that runs a model, an internet connection, and 10 USDC to stake when you are ready for buyers.">
        <Hardware />
        <FitMatrix />
        <p className={styles.small}>
          Each cell names the engine setup picks. A Mac gives about two thirds of its memory to a model; an NVIDIA card gives all of it. AMD and Intel GPUs are not supported yet. <a href="/providers/models">Every model you can serve</a>, from models made for phones to data-centre models, has a check for your machine or phone.
        </p>
      </Section>

      <Section id="how" title="From connected to paid" lede="Admission is a set of automatic checks, not a person. A failed check says what to fix.">
        <NodePath />
      </Section>

      <Section id="start" title="Three ways to start" lede="Same node, same result. Pick whichever suits you.">
        <SetupWays />
      </Section>

      <Section id="offers" title="Who you would compete with" lede="Every live offer on the network. Price below them, answer faster, or serve what nobody else does.">
        <LiveOffers />
      </Section>

      <Section id="developers" title="What model developers are paid" lede="Buyers also pay 1% to the developer of the model you serve. Once a day it moves into that model’s vault on Solana.">
        <DevVaults />
      </Section>

      <Section id="questions" title="Questions" lede="The short answers. The docs have the long ones.">
        <div className={styles.faq}>
          {providerFaq.map((f) => (
            <details key={f.q} className={styles.item}>
              <summary>
                {f.q}
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M3 6l5 5 5-5" stroke="currentColor" strokeWidth="1.5" />
                </svg>
              </summary>
              <p>{inline(f.a)}</p>
            </details>
          ))}
        </div>
      </Section>

      <section className={styles.close} aria-labelledby="close-title">
        <h2 id="close-title" className={styles.title}>
          Put it to work
        </h2>
        <div className={styles.actions}>
          <Button href="/app/provider" arrow>
            Set up a node
          </Button>
          <Button href="/docs/run-a-node" variant="secondary">
            Read the guide
          </Button>
        </div>
      </section>
    </div>
  );
}
