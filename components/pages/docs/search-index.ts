/**
 * The docs search index: one entry per page and one per heading, each with its section's text. Served as a static
 * file (/docs/search.json) that the search box fetches the first time it is used, so no page carries it.
 */
import { docs, type DocBlock } from "@/content/docs";

export type SearchEntry = { href: string; page: string; title: string; text: string };

/** Heading anchor: "3. Admission and stake" -> "admission-and-stake". */
export const slugify = (s: string) =>
  s.toLowerCase().replace(/^\d+\.\s*/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const plain = (s: string) => s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/`/g, "");

function textOf(b: DocBlock): string {
  if ("p" in b) return plain(b.p);
  if ("note" in b) return plain(b.note);
  if ("ul" in b) return b.ul.map(plain).join(" ");
  if ("ol" in b) return b.ol.map(plain).join(" ");
  if ("table" in b) return b.table.rows.map((r) => r.map(plain).join(": ")).join(". ");
  return "";
}

export function searchIndex(): SearchEntry[] {
  return docs.flatMap((d) => {
    const out: SearchEntry[] = [{ href: `/docs/${d.slug}`, page: "Docs", title: d.title, text: d.description }];
    for (const b of d.blocks) {
      if ("h" in b) out.push({ href: `/docs/${d.slug}#${slugify(b.h)}`, page: d.nav, title: b.h.replace(/^\d+\.\s*/, ""), text: "" });
      else {
        const t = textOf(b);
        if (t) out[out.length - 1]!.text += ` ${t}`;
      }
    }
    return out.map((e) => ({ ...e, text: e.text.trim() }));
  });
}
