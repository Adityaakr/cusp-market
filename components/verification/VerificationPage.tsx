/**
 * /verification: how an answer is checked, in the order a doubter asks. First a real receipt checked in the browser,
 * then any answer the reader brings (a request id or a pasted receipt), then what holds today with the limit of each claim, the live evidence for it, and what is still to come. Nothing
 * here may claim more than runs today (docs/spec.md sections 6 and 8); planned work stays in the Coming column.
 */
import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Backers, LatestRoots } from "./Evidence";
import { AnswerLab, Lab } from "./Lab";
import styles from "./Verification.module.css";

const today: { title: string; holds: string; limit: string }[] = [
  {
    title: "Every answer is signed",
    holds: "The provider’s node signs the model, the exact build, the token counts, and a fingerprint of your request and of the answer. It cannot take that back later, and any edit breaks the signature.",
    limit: "It proves what the provider claimed, not that the model ran.",
  },
  {
    title: "Every hour is anchored on Solana",
    holds: "CUSP rolls the hour’s receipts into one fingerprint, the root, and writes it to a Solana account that is never rewritten. From then on, a changed receipt no longer fits.",
    limit: "It fixes what was recorded, and when. Solana does not check models.",
  },
  {
    title: "Independent providers post stake",
    holds: "At least 10 USDC, locked on Solana under the identity their receipts name. Taking it out has a 7-day wait.",
    limit: "Nothing takes that stake away yet. What a bad receipt costs a provider today is the payment for that answer.",
  },
  {
    title: "Nodes get test prompts",
    holds: "CUSP’s verifier sends a node 12 ordinary-looking prompts and compares its answers with the real model’s. It also checks token counts, tool calls and speed, and publishes the result. A node that fails gets less traffic, or none, and the reason shows on its endpoint.",
    limit: "Not every node has had this test, and a node can serve before it does. A pass does not vouch for any single answer.",
  },
  {
    title: "New providers start with a daily limit",
    holds: "A provider that passes the test prompts moves to probation on Solana and stays there for at least 7 days, 1,000 requests and 5 different buyers. Until it is active, it gets at most 20 times its stake in paid requests a day.",
    limit: "Providers awaiting admission or on probation already serve paid requests, within that limit. CUSP’s own nodes are not on probation.",
  },
];

const coming: { topic: string; now: string; next: string; name: string }[] = [
  {
    topic: "Did the right model answer?",
    now: "A signature on every answer, and test prompts for some nodes.",
    name: "Spot checks",
    next: "Verifiers run a sample of real requests again and compare. A provider caught serving a cheaper model loses stake.",
  },
  {
    topic: "What if it goes wrong?",
    now: "A failed answer is not charged.",
    name: "Guaranteed tier",
    next: "A promised speed, with an automatic refund from the provider’s stake when it is missed.",
  },
  {
    topic: "Who can read my prompt?",
    now: "CUSP passes it on, and the provider’s engine reads it to answer.",
    name: "Confidential tier",
    next: "Models run in secure hardware that shows which build answered and keeps the prompt from the provider.",
  },
];

function Section({ id, title, lede, children }: { id: string; title: string; lede: string; children: ReactNode }) {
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

export function VerificationPage() {
  return (
    <div className={styles.page}>
      <Section id="check" title="Check a real one" lede="This receipt is from the live network. Your browser checks its signatures, works out the hour’s root and reads the same root from Solana. Change a value and see what breaks.">
        <Lab />
      </Section>

      <Section id="answer" title="Check an answer" lede="Paste a request id or a whole receipt, and the answer you got if you have it. Each check says whether it passes, fails or could not run, and why. Your browser checks the signatures, hashes and times again itself.">
        <AnswerLab />
      </Section>

      <Section id="today" title="What is proven today" lede="Five things hold for the answers you get now. Each has a limit, and the limit is part of the claim.">
        <ol className={styles.claims}>
          {today.map((c) => (
            <li key={c.title}>
              <h3>{c.title}</h3>
              <p>{c.holds}</p>
              <p className={styles.limit}>
                <b>The limit</b>
                {c.limit}
              </p>
            </li>
          ))}
        </ol>
        <Backers />
        <LatestRoots />
      </Section>

      <Section id="coming" title="What is coming" lede="None of this runs yet. Each one moves up this page on the day it does.">
        <div className={styles.coming}>
          {coming.map((c) => (
            <article key={c.name}>
              <h3>{c.topic}</h3>
              <div>
                <span className={styles.now}>Today</span>
                <p>{c.now}</p>
              </div>
              <div>
                <span className={styles.next}>Coming</span>
                <p>
                  <b>{c.name}.</b> {c.next}
                </p>
              </div>
            </article>
          ))}
        </div>
      </Section>

      <section className={styles.close} aria-labelledby="close-title">
        <h2 id="close-title" className={styles.title}>
          Check receipts in your own code
        </h2>
        <div className={styles.actions}>
          <Button href="/docs/receipts" arrow>
            Read the guide
          </Button>
          <Button href="/app/playground" variant="secondary">
            Ask a model
          </Button>
        </div>
      </section>
    </div>
  );
}
