/**
 * "Change one line, get a receipt": the agents section's lead card. Left, the three steps from an existing SDK call to
 * a checked answer, with the docs and machine-readable entry points. Right, a code window per client with the one
 * changed line marked, and under it a one-line result, as a terminal would print it. On desktop the window takes the
 * left column's height, whichever tab is open, and every sample fills it without scrolling either way.
 */
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { CodeWindow } from "@/components/ui/code/CodeWindow";
import { apiBase } from "@/lib/site";
import { snippets } from "./snippets";
import styles from "./ChangeOneLine.module.css";

const steps = [
  { title: "Change the base URL", text: `Point the SDK, MCP client or Agent Kit you already use at ${apiBase.replace(/^https?:\/\//, "")}/v1.` },
  { title: "Send the request", text: "The same chat-completions call, for any open model. Add a provider object to route by price, speed or tier." },
  { title: "Read the signed receipt", text: "Every response carries a cusp object: who served it, the tier, the cost and a receipt signed by that node." },
];

export function ChangeOneLine() {
  return (
    <div className={styles.card}>
      <div className={styles.left}>
        <div className={styles.head}>
          <h3 className={styles.title}>Change one line, get a receipt</h3>
          <p className={styles.lede}>
            Keep your SDK, your agent framework or your MCP client. Point it at CUSP, and every answer arrives with a receipt the
            agent can check before it trusts the result.
          </p>
        </div>
        <ol className={styles.steps}>
          {steps.map((s, i) => (
            <li key={s.title} className={styles.step}>
              <span className={styles.stepNo} aria-hidden="true">
                {i + 1}
              </span>
              <div>
                <p className={styles.stepTitle}>{s.title}</p>
                <p className={styles.stepText}>{s.text}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className={styles.actions}>
          <Button href="/docs/quickstart" variant="primary" arrow>
            Quickstart
          </Button>
          <Button href="/agents/buy" variant="secondary">
            Set up an agent
          </Button>
        </div>
        <ul className={styles.links} aria-label="Machine-readable entry points">
          <li>
            <a href="/llms.txt">llms.txt</a>
          </li>
          <li>
            <a href="/openapi.json">OpenAPI spec</a>
          </li>
          <li>
            <a href={`${apiBase}/v1/models`}>Model catalogue (JSON)</a>
          </li>
        </ul>
      </div>

      <div className={styles.right}>
        <CodeWindow
          samples={snippets}
          title="Ways to call CUSP"
          className={styles.code}
          footer={
            <p className={styles.result}>
              <span className={styles.resultText}>
                <span className={styles.ok}>200 OK</span> · checked provider · receipt signed · 516 ms
              </span>
              <Link href="/verification" className={styles.resultLink}>
                Check an answer
              </Link>
            </p>
          }
        />
      </div>
    </div>
  );
}
