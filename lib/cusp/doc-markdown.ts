/**
 * The developer docs (content/docs.ts) as plain markdown, so an agent reads /docs.md and /docs/<page>.md instead of
 * scraping HTML. Links to the site's own paths become absolute.
 */
import { docIntro, docs, type Doc, type DocBlock } from "@/content/docs";

export const MARKDOWN_SITE = "https://cusp.fi";

const absolute = (s: string) => s.replace(/\]\(\//g, `](${MARKDOWN_SITE}/`);
const cell = (s: string) => absolute(s).replace(/\|/g, "\\|").replace(/\n/g, " ");

function block(b: DocBlock): string {
  if ("h" in b) return `## ${b.h}`;
  if ("p" in b) return absolute(b.p);
  if ("ul" in b) return b.ul.map((x) => `- ${absolute(x)}`).join("\n");
  if ("ol" in b) return b.ol.map((x, i) => `${i + 1}. ${absolute(x)}`).join("\n");
  if ("code" in b) return `${b.title ? `${absolute(b.title)}:\n\n` : ""}\`\`\`${b.lang}\n${b.code.replace(/\n$/, "")}\n\`\`\``;
  if ("table" in b) return [`| ${b.table.head.map(cell).join(" | ")} |`, `|${b.table.head.map(() => "---").join("|")}|`, ...b.table.rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
  return `> ${absolute(b.note)}`;
}

export function docMarkdown(doc: Doc): string {
  return [`# ${doc.title}`, doc.description, ...doc.blocks.map(block), `HTML: ${MARKDOWN_SITE}/docs/${doc.slug}. All docs: ${MARKDOWN_SITE}/docs.md. For agents: ${MARKDOWN_SITE}/agents.md.`].join("\n\n") + "\n";
}

export function docsIndexMarkdown(): string {
  return [`# ${docIntro.title}`, docIntro.description, absolute(docIntro.checks), docs.map((d) => `- [${d.nav}](${MARKDOWN_SITE}/docs/${d.slug}.md): ${d.description}`).join("\n"), `For agents: ${MARKDOWN_SITE}/agents.md`].join("\n\n") + "\n";
}

export const markdownHeaders = { "content-type": "text/markdown; charset=utf-8", "cache-control": "public, max-age=300" };
