/**
 * How a payment moves, as a ruled strip read left to right: who acts, what crosses the wire, what it means. Two
 * flows: pay per request (x402) and a payment session. Static, no data; the pages around it carry the live samples.
 */
import styles from "./Developers.module.css";

type Beat = { who: "You" | "CUSP"; wire: string; text: string };

const FLOWS: Record<"x402" | "session", { title: string; beats: Beat[] }> = {
  x402: {
    title: "One request, one payment",
    beats: [
      { who: "You", wire: "POST /v1/chat/completions", text: "The request, with no key." },
      { who: "CUSP", wire: "402 + accepts[]", text: "The most it can cost, and where to pay." },
      { who: "You", wire: "PAYMENT-SIGNATURE", text: "The same request, with one signed USDC transfer." },
      { who: "CUSP", wire: "200 + receipt", text: "The answer, its receipt and the transaction." },
    ],
  },
  session: {
    title: "One deposit, many requests",
    beats: [
      { who: "You", wire: "open + deposit", text: "One transaction. Your session key is the only signer." },
      { who: "You", wire: "request + voucher", text: "Signed total of what you accepted so far." },
      { who: "CUSP", wire: "200 + receipt", text: "The answer and what it cost. You check both." },
      { who: "You", wire: "next voucher", text: "Signed only if the receipt is right. Then repeat, or close." },
    ],
  },
};

export function PayFlow({ kind }: { kind: "x402" | "session" }) {
  const f = FLOWS[kind];
  return (
    <figure className={styles.panel}>
      <figcaption className={styles.panelHead}>
        <span>{f.title}</span>
      </figcaption>
      <ol className={styles.stages}>
        {f.beats.map((b, i) => (
          <li key={b.wire}>
            <span className={styles.stageNo} aria-hidden="true">
              {i + 1}
            </span>
            <b>{b.who}</b>
            <code>{b.wire}</code>
            <span className={styles.stageText}>{b.text}</span>
          </li>
        ))}
      </ol>
    </figure>
  );
}
