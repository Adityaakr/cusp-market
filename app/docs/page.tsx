import type { Metadata } from "next";
import Link from "next/link";
import { ModelCode } from "@/components/developers/ModelCode";
import { callSamples } from "@/components/developers/samples";
import { DocsShell, GROUPS, inline } from "@/components/pages/DocPage";
import styles from "@/components/pages/docs/Docs.module.css";
import { Button } from "@/components/ui/Button";
import { docIntro, docs } from "@/content/docs";

export const metadata: Metadata = {
  title: "Docs — CUSP",
  description: docIntro.description,
};

export default function DocsIndex() {
  return (
    <DocsShell title={docIntro.title} description={docIntro.description} active={null}>
      <p className={styles.p}>{inline(docIntro.checks)}</p>
      <div className={styles.start}>
        <ModelCode samples={callSamples} title="One request" />
        <div className={styles.startActions}>
          <Button href="/app/keys" arrow>
            Get a key
          </Button>
          <Button href="/docs/x402" variant="secondary">
            Pay per request, no key
          </Button>
        </div>
      </div>
      <div className={styles.index}>
        {GROUPS.map((g) => (
          <section key={g.label} className={styles.indexGroup}>
            <h2>{g.label}</h2>
            <ul>
              {g.slugs.flatMap((s) => {
                const d = docs.find((x) => x.slug === s);
                return d
                  ? [
                      <li key={s}>
                        <Link href={`/docs/${s}`}>
                          <span className={styles.cardTitle}>{d.nav}</span>
                          <span className={styles.cardText}>{d.description}</span>
                        </Link>
                      </li>,
                    ]
                  : [];
              })}
            </ul>
          </section>
        ))}
      </div>
    </DocsShell>
  );
}
