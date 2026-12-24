import type { Metadata } from "next";
import Link from "next/link";
import { DocArticle, DocsShell } from "@/components/pages/DocPage";
import styles from "@/components/pages/DocPage.module.css";
import { docIntro, docs } from "@/content/docs";
import { apiBase, brand } from "@/lib/site";

export const metadata: Metadata = {
  title: "Docs — CUSP",
  description: docIntro.description,
};

export default function DocsIndex() {
  return (
    <DocsShell eyebrow="docs" title={docIntro.title} description={docIntro.description} active={null}>
      <DocArticle
        blocks={[
          { p: brand.description },
          {
            p: `The API lives at \`${apiBase}/v1\` and follows the standard chat-completions format, so the SDKs, frameworks and agents you already use work as is: change the base URL and keep your code.`,
          },
        ]}
      />
      <div className={styles.cards}>
        {docs.map((d) => (
          <Link key={d.slug} href={`/docs/${d.slug}`} className={styles.cardLink}>
            <span className={styles.cardTitle}>{d.nav}</span>
            <span className={styles.cardText}>{d.description}</span>
          </Link>
        ))}
      </div>
    </DocsShell>
  );
}
