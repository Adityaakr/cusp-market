/**
 * How a node goes from connected to paid, as five steps over one rule: connect, admission, stake and price, probation,
 * full traffic. The numbers are the program's and the verifier's (docs/spec.md sections 8 and 9).
 */
import styles from "./NodePath.module.css";

const steps: { title: string; figure: string; unit: string; body: string }[] = [
  { title: "Connect", figure: "0", unit: "open ports", body: "cusp-node makes its receipt key and dials out to CUSP. No domain, no tunnel, no router settings." },
  { title: "Stake and price", figure: "10", unit: "USDC minimum stake", body: "Register with a stake and post your price per 1M tokens on chain. Change it whenever you like. The stake stays yours to withdraw." },
  { title: "Admission", figure: "12", unit: "canary prompts", body: "Streaming, receipts, tool calls, token counts, and answers compared with the real model’s. Canaries start when you connect, before you stake." },
  { title: "Probation", figure: "7", unit: "days", body: "Paid traffic starts at half score. It ends after 7 days, 1,000 requests and 5 different buyers." },
  { title: "Full traffic", figure: "14", unit: "day window", body: "Reliability, checks, first-token time and value over 14 days set your share. You are credited after every checked answer." },
];

export function NodePath() {
  return (
    <ol className={styles.path}>
      {steps.map((s, i) => (
        <li key={s.title} className={styles.step}>
          <h3 className={styles.title}>
            <span className={styles.num} aria-hidden="true">
              {i + 1}
            </span>
            {s.title}
          </h3>
          <p className={styles.figure}>
            <b>{s.figure}</b> {s.unit}
          </p>
          <p className={styles.body}>{s.body}</p>
        </li>
      ))}
    </ol>
  );
}
