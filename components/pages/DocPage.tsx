/**
 * Docs layout: a sidebar of grouped pages with search, the article, and an "On this page" outline that follows the
 * scroll. Numbered headings ("1. Get a key") render as steps joined by a progress rule; consecutive code samples
 * become one tabbed code window, with a model picker when they name a model; "GET /v1/models" headings carry a method badge; a page can place live panels under its
 * headings; notes are callouts; every page ends with previous and next links. On a phone the sidebar folds into a menu
 * under the navigation. Content lives in content/docs.ts and content/developer-docs.ts.
 */
import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import type { CodeSample } from "@/components/ui/code/CodeWindow";
import { ModelCode } from "@/components/developers/ModelCode";
import { Widget } from "@/components/developers/widgets";
import { docs, type Doc, type DocBlock, type DocWidget } from "@/content/docs";
import { DocsSearch } from "./docs/DocsSearch";
import { DocsToc } from "./docs/DocsToc";
import { slugify } from "./docs/search-index";
import styles from "./docs/Docs.module.css";

const methodOf = (h: string) => /^(GET|POST|PATCH|DELETE)\s+(\/.*)$/.exec(h);

function HeadingText({ h }: { h: string }) {
  const m = methodOf(h);
  if (!m) return h;
  return (
    <>
      <span className={styles.method}>{m[1]}</span> <span className={styles.path}>{m[2]}</span>
    </>
  );
}

const stepOf = (h: string) => /^(\d+)\.\s+(.*)$/.exec(h);

/** Render `code` and [text](href) inside a line of copy. */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined)
      out.push(
        <code key={m.index} className={styles.inlineCode}>
          {m[1]}
        </code>,
      );
    else {
      const href = m[3]!;
      out.push(
        href.startsWith("/") ? (
          <Link key={m.index} href={href} className={styles.link}>
            {m[2]}
          </Link>
        ) : (
          <a key={m.index} href={href} className={styles.link} target="_blank" rel="noreferrer">
            {m[2]}
          </a>
        ),
      );
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const LANG_LABEL: Record<string, string> = { ts: "TypeScript", js: "JavaScript", py: "Python", sh: "Shell", json: "JSON", toml: "TOML", yaml: "YAML" };

function Table({ block }: { block: Extract<DocBlock, { table: unknown }> }) {
  return (
    <div className={styles.tableWrap} tabIndex={0} role="region" aria-label={`${block.table.head[0]!.replace(/`/g, "")} table`}>
      <table className={styles.table}>
        <thead>
          <tr>
            {block.table.head.map((h) => (
              <th key={h} scope="col">
                {inline(h)}
              </th>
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

function Block({ block }: { block: DocBlock }) {
  if ("p" in block) return <p className={styles.p}>{inline(block.p)}</p>;
  if ("note" in block)
    return (
      <aside className={styles.callout}>
        <span className={styles.calloutLabel}>Note</span>
        <p>{inline(block.note)}</p>
      </aside>
    );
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
  if ("table" in block) return <Table block={block} />;
  return null;
}

type Group = { kind: "code"; samples: CodeSample[] } | { kind: "block"; block: DocBlock };

/** Merge runs of code blocks into one tabbed window. */
function group(blocks: DocBlock[]): Group[] {
  const out: Group[] = [];
  blocks.forEach((b, i) => {
    if ("code" in b) {
      const sample: CodeSample = { id: `c${i}`, label: b.title ?? LANG_LABEL[b.lang] ?? b.lang, lang: b.lang, code: b.code };
      const prev = out[out.length - 1];
      const before = blocks[i - 1];
      const titled = before !== undefined && "code" in before && Boolean(before.title);
      if (prev?.kind === "code" && b.title && titled && !prev.samples.some((s) => s.label === sample.label)) prev.samples.push(sample);
      else out.push({ kind: "code", samples: [sample] });
    } else out.push({ kind: "block", block: b });
  });
  return out;
}

/** A section's blocks. A panel goes after the opening paragraph, so the reader knows what it is looking at. */
function Run({ blocks, widget }: { blocks: DocBlock[]; widget?: DocWidget }) {
  if (widget) {
    const at = blocks[0] && "p" in blocks[0] ? 1 : 0;
    return (
      <>
        <Run blocks={blocks.slice(0, at)} />
        <div className={styles.widget}>
          <Widget name={widget} />
        </div>
        <Run blocks={blocks.slice(at)} />
      </>
    );
  }
  return (
    <>
      {group(blocks).map((g, i) =>
        g.kind === "code" ? (
          <ModelCode key={i} samples={g.samples} title={g.samples.length === 1 ? g.samples[0]!.label : undefined} lineNumbers={g.samples.some((s) => s.code.includes("\n"))} className={styles.code} />
        ) : (
          <Block key={i} block={g.block} />
        ),
      )}
    </>
  );
}

/** Split the article at its headings: plain sections, and numbered steps that share a progress rule. */
export function DocArticle({ blocks, widgets = {} }: { blocks: DocBlock[]; widgets?: Doc["widgets"] }) {
  const sections: { h?: string; blocks: DocBlock[] }[] = [{ blocks: [] }];
  for (const b of blocks) {
    if ("h" in b) sections.push({ h: b.h, blocks: [] });
    else sections[sections.length - 1]!.blocks.push(b);
  }
  return (
    <>
      {sections.map((s, i) => {
        if (!s.h) return <Run key={i} blocks={s.blocks} widget={widgets[""]} />;
        const step = stepOf(s.h);
        if (step)
          return (
            <section key={i} className={styles.step}>
              <span className={styles.stepNo} aria-hidden="true">
                {step[1]}
              </span>
              <h2 id={slugify(s.h)} className={styles.h}>
                <span className={styles.srOnly}>Step {step[1]}: </span>
                {step[2]}
              </h2>
              <Run blocks={s.blocks} widget={widgets[s.h]} />
            </section>
          );
        return (
          <Fragment key={i}>
            <h2 id={slugify(s.h)} className={styles.h}>
              <HeadingText h={s.h} />
            </h2>
            <Run blocks={s.blocks} widget={widgets[s.h]} />
          </Fragment>
        );
      })}
    </>
  );
}

export const GROUPS: { label: string; slugs: string[] }[] = [
  { label: "Get started", slugs: ["quickstart", "models"] },
  { label: "API", slugs: ["api", "routing", "receipts"] },
  { label: "Tools", slugs: ["sdk", "mcp", "agents"] },
  { label: "Paying", slugs: ["credits", "x402", "sessions", "payments"] },
  { label: "Providers and model developers", slugs: ["run-a-node", "provider-payouts", "claim-a-model"] },
];

function Sidebar({ active }: { active: string | null }) {
  const bySlug = new Map(docs.map((d) => [d.slug, d]));
  const known = new Set(GROUPS.flatMap((g) => g.slugs));
  const rest = docs.filter((d) => !known.has(d.slug));
  const link = (d: Doc) => (
    <li key={d.slug}>
      <Link href={`/docs/${d.slug}`} aria-current={active === d.slug ? "page" : undefined}>
        {d.nav}
      </Link>
    </li>
  );
  return (
    <nav className={styles.sideNav} aria-label="Docs">
      <ul className={styles.sideGroup}>
        <li>
          <Link href="/docs" aria-current={active === null ? "page" : undefined}>
            Overview
          </Link>
        </li>
        <li>
          <Link href="/verification">How verification works</Link>
        </li>
      </ul>
      {GROUPS.map((g) => (
        <div key={g.label}>
          <p className={styles.sideLabel}>{g.label}</p>
          <ul className={styles.sideGroup}>{g.slugs.flatMap((s) => (bySlug.get(s) ? [link(bySlug.get(s)!)] : []))}</ul>
        </div>
      ))}
      {rest.length ? <ul className={styles.sideGroup}>{rest.map(link)}</ul> : null}
      <div>
        <p className={styles.sideLabel}>Files and status</p>
        <ul className={styles.sideGroup}>
          <li>
            <a href="/llms.txt">llms.txt</a>
          </li>
          <li>
            <a href="/openapi.json">OpenAPI spec</a>
          </li>
          <li>
            <Link href="/status">Status</Link>
          </li>
        </ul>
      </div>
    </nav>
  );
}

export function DocsShell({
  title,
  description,
  active,
  children,
}: {
  title: string;
  description: string;
  active: string | null;
  children: ReactNode;
}) {
  const doc = active ? docs.find((d) => d.slug === active) : undefined;
  const order = [null, ...docs.map((d) => d.slug)];
  const at = order.indexOf(active);
  const prevSlug = at > 0 ? order[at - 1] : undefined;
  const nextSlug = at >= 0 && at < order.length - 1 ? order[at + 1] : undefined;
  const label = (s: string | null | undefined) => (s === null ? "Overview" : docs.find((d) => d.slug === s)?.nav ?? "");
  const href = (s: string | null | undefined) => (s === null ? "/docs" : `/docs/${s}`);
  const toc = (doc?.blocks ?? []).flatMap((b) => ("h" in b ? [{ id: slugify(b.h), label: b.h.replace(/^\d+\.\s*/, "") }] : []));

  return (
    <div className={styles.shell}>
      <details className={styles.mobileMenu}>
        <summary>
          <span>Docs</span>
          <span className={styles.mobileCurrent}>{doc?.nav ?? "Overview"}</span>
        </summary>
        <div className={styles.mobilePanel}>
          <DocsSearch />
          <Sidebar active={active} />
        </div>
      </details>
      <aside className={styles.side}>
        <div className={styles.sideInner}>
          <DocsSearch />
          <Sidebar active={active} />
        </div>
      </aside>
      <article className={styles.article}>
        <p className={styles.crumbs}>
          <Link href="/docs">Docs</Link>
          {doc ? (
            <>
              <span aria-hidden="true">/</span>
              <span>{doc.nav}</span>
            </>
          ) : null}
          <a href={doc ? `/docs/${doc.slug}.md` : "/docs.md"} className={styles.asMarkdown}>
            This page as markdown
          </a>
        </p>
        <h1 className={styles.title}>{title}</h1>
        <p className={styles.lede}>{description}</p>
        <div className={styles.body}>{children}</div>
        <nav className={styles.pager} aria-label="Previous and next">
          {prevSlug !== undefined ? (
            <Link href={href(prevSlug)} className={styles.prev}>
              <small>Previous</small>
              {label(prevSlug)}
            </Link>
          ) : (
            <span />
          )}
          {nextSlug !== undefined ? (
            <Link href={href(nextSlug)} className={styles.next}>
              <small>Next</small>
              {label(nextSlug)}
            </Link>
          ) : null}
        </nav>
      </article>
      <aside className={styles.tocCol}>
        <DocsToc items={toc} />
      </aside>
    </div>
  );
}
