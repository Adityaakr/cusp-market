"use client";

/**
 * A model's answer, rendered from Markdown (lib/cusp/markdown.ts) as React elements: never HTML from the answer, so
 * nothing in it can run. Links open in a new tab, only to http(s) and mailto. Code blocks have a copy button.
 */
import { Fragment, useMemo, type ReactNode } from "react";
import { parseMarkdown, streamingText, type Block, type Inline } from "@/lib/cusp/markdown";
import { useCopy } from "../api";
import { MiniButton } from "../ui";
import styles from "./Markdown.module.css";

/** `streaming`: the answer is still arriving, so a last line whose kind of block is not known yet waits (streamingText). */
export function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const blocks = useMemo(() => parseMarkdown(streaming ? streamingText(text) : text), [text, streaming]);
  return <div className={styles.md}>{blocks.map((b, i) => <BlockView key={i} b={b} />)}</div>;
}

function BlockView({ b }: { b: Block }): ReactNode {
  switch (b.t) {
    case "heading": {
      const H = `h${Math.min(6, b.level + 2)}` as "h3";
      return <H className={styles[`h${b.level}`]}>{inline(b.c)}</H>;
    }
    case "para":
      return <p>{inline(b.c)}</p>;
    case "code":
      return <CodeBlock lang={b.lang} code={b.v} />;
    case "list": {
      const items = b.items.map((item, i) => (
        <li key={i}>
          {item.length === 1 && item[0]!.t === "para" ? inline(item[0]!.c) : item.map((x, j) => <BlockView key={j} b={x} />)}
        </li>
      ));
      return b.ordered ? <ol start={b.start === 1 ? undefined : b.start}>{items}</ol> : <ul>{items}</ul>;
    }
    case "quote":
      return <blockquote>{b.c.map((x, i) => <BlockView key={i} b={x} />)}</blockquote>;
    case "table":
      return (
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                {b.head.map((c, i) => (
                  <th key={i} style={b.align[i] ? { textAlign: b.align[i]! } : undefined}>
                    {inline(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j} style={b.align[j] ? { textAlign: b.align[j]! } : undefined}>
                      {inline(c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "rule":
      return <hr />;
  }
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const copy = useCopy();
  return (
    <div className={styles.code}>
      <div className={styles.codeBar}>
        <span>{lang || "code"}</span>
        <MiniButton onClick={() => copy(code, "Code copied")}>Copy</MiniButton>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function inline(nodes: Inline[]): ReactNode {
  return nodes.map((n, i) => {
    switch (n.t) {
      case "text":
        return <Fragment key={i}>{n.v}</Fragment>;
      case "br":
        return <br key={i} />;
      case "code":
        return <code key={i}>{n.v}</code>;
      case "strong":
        return <strong key={i}>{inline(n.c)}</strong>;
      case "em":
        return <em key={i}>{inline(n.c)}</em>;
      case "del":
        return <del key={i}>{inline(n.c)}</del>;
      case "link":
        return (
          <a key={i} href={n.href} target="_blank" rel="noopener noreferrer nofollow">
            {inline(n.c)}
          </a>
        );
    }
  });
}
