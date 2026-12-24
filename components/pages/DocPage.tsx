/**
 * Docs layout: the inner-page hero, then one raised surface (the legal pages' card) holding a sticky sidebar of the
 * docs and the article. Content lives in content/docs.ts; inline `code` and [text](href) are rendered here.
 */
import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { docs, type DocBlock } from "@/content/docs";
import { InnerHero } from "./InnerHero";
import hero from "./InnerHero.module.css";
import styles from "./DocPage.module.css";

/** Heading anchor: "3. Admission and stake" -> "admission-and-stake". */
export const slugify = (s: string) =>
  s.toLowerCase().replace(/^\d+\.\s*/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Render `code` and [text](href) inside a line of copy. */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(<code key={m.index} className={styles.inlineCode}>{m[1]}</code>);
    else {
      const href = m[3];
      out.push(
        href.startsWith("/") ? (
          <Link key={m.index} href={href} className={styles.link}>{m[2]}</Link>
        ) : (
          <a key={m.index} href={href} className={styles.link} target="_blank" rel="noreferrer">{m[2]}</a>
        ),
      );
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Block({ block }: { block: DocBlock }) {
  if ("h" in block) return <h2 id={slugify(block.h)} className={styles.h}>{block.h}</h2>;
  if ("p" in block) return <p className={styles.p}>{inline(block.p)}</p>;
  if ("note" in block) return <p className={styles.note}>{inline(block.note)}</p>;
  if ("ul" in block || "ol" in block) {
    const items = "ul" in block ? block.ul : block.ol;
    const List = "ul" in block ? "ul" : "ol";
    return (
      <List className={"ul" in block ? styles.ul : styles.ol}>
        {items.map((item) => (
          <li key={item}>{inline(item)}</li>
        ))}
      </List>
    );
  }
  if ("code" in block)
    return (
      <figure className={styles.codeFigure}>
        {block.title ? <figcaption className={styles.codeTitle}>{block.title}</figcaption> : null}
        <pre className={styles.code}>
          <code>{block.code}</code>
        </pre>
      </figure>
    );
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            {block.table.head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.table.rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>{inline(cell)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DocsShell({
  eyebrow,
  title,
  description,
  active,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  active: string | null;
  children: ReactNode;
}) {
  return (
    <InnerHero eyebrow={eyebrow} title={title} description={description}>
      <div className={`${hero.surfaceCard} ${styles.surface}`}>
        <nav className={styles.side} aria-label="Docs">
          <Link href="/docs" className={styles.sideLink} aria-current={active === null ? "page" : undefined}>
            Overview
          </Link>
          {docs.map((d) => (
            <Link key={d.slug} href={`/docs/${d.slug}`} className={styles.sideLink} aria-current={active === d.slug ? "page" : undefined}>
              {d.nav}
            </Link>
          ))}
          <span className={styles.sideRule} aria-hidden="true" />
          <a href="/llms.txt" className={styles.sideLink}>llms.txt</a>
          <a href="/openapi.json" className={styles.sideLink}>OpenAPI spec</a>
          <Link href="/status" className={styles.sideLink}>Status</Link>
        </nav>
        <article className={styles.article}>{children}</article>
      </div>
    </InnerHero>
  );
}

export function DocArticle({ blocks }: { blocks: DocBlock[] }) {
  return (
    <>
      {blocks.map((b, i) => (
        <Fragment key={i}>
          <Block block={b} />
        </Fragment>
      ))}
    </>
  );
}
