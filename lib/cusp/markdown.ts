/**
 * The Markdown a model answers in, parsed into a small tree the chat renders as React elements. Nothing here is ever
 * HTML: text stays text (React escapes it), raw HTML in an answer shows as the characters it is, and a link is kept
 * only for http(s) and mailto addresses. It reads a partial answer too, so a stream renders as it arrives (an open
 * code fence is a code block until it closes).
 *
 * Blocks: headings, paragraphs (a single newline is a line break, as chat answers mean it), bullet and numbered lists
 * (nested by indent), fenced code with its language, tables, quotes and rules. Inline: code, bold, italic,
 * strikethrough, links and bare web addresses.
 */

export type Inline =
  | { t: "text"; v: string }
  | { t: "br" }
  | { t: "code"; v: string }
  | { t: "strong" | "em" | "del"; c: Inline[] }
  | { t: "link"; href: string; c: Inline[] };

export type Align = "left" | "center" | "right" | null;

export type Block =
  | { t: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; c: Inline[] }
  | { t: "para"; c: Inline[] }
  | { t: "code"; lang: string; v: string; open: boolean }
  | { t: "list"; ordered: boolean; start: number; items: Block[][] }
  | { t: "quote"; c: Block[] }
  | { t: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { t: "rule" };

/** A link target the chat may open: http(s) or mailto, nothing else (no javascript:, data: or relative paths). */
export function safeHref(raw: string): string | null {
  const href = raw.trim().replace(/^<|>$/g, "");
  if (!/^(https?:\/\/|mailto:)/i.test(href)) return null;
  try {
    const u = new URL(href);
    return u.protocol === "http:" || u.protocol === "https:" || u.protocol === "mailto:" ? u.href : null;
  } catch {
    return null;
  }
}

/* ---------- inline ---------- */

const DELIMS: [string, "strong" | "em" | "del"][] = [
  ["**", "strong"],
  ["__", "strong"],
  ["~~", "del"],
  ["*", "em"],
  ["_", "em"],
];

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ t: "text", v: text });
    text = "";
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    const rest = src.slice(i);
    // A backslash keeps the next punctuation as text.
    if (ch === "\\" && i + 1 < src.length && /[\\`*_{}[\]()#+\-.!|~>]/.test(src[i + 1]!)) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === "\n") {
      flush();
      out.push({ t: "br" });
      i++;
      continue;
    }
    if (ch === "`") {
      const run = /^`+/.exec(rest)![0];
      const end = src.indexOf(run, i + run.length);
      if (end > 0) {
        flush();
        out.push({ t: "code", v: src.slice(i + run.length, end).replace(/^ (.+) $/, "$1") });
        i = end + run.length;
        continue;
      }
    }
    if (ch === "[") {
      const m = /^\[((?:[^\[\]\\]|\\.)*)\]\(([^()\s]+(?:\([^()\s]*\))?[^()\s]*)(?:\s+"[^"]*")?\)/.exec(rest);
      if (m) {
        const href = safeHref(m[2]!);
        flush();
        if (href) out.push({ t: "link", href, c: parseInline(m[1]!) });
        else out.push(...parseInline(m[1]!));
        i += m[0].length;
        continue;
      }
    }
    if (ch === "<") {
      const m = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(rest);
      const href = m ? safeHref(m[1]!) : null;
      if (m && href) {
        flush();
        out.push({ t: "link", href, c: [{ t: "text", v: m[1]! }] });
        i += m[0].length;
        continue;
      }
    }
    if ((ch === "h" || ch === "H") && /^https?:\/\//i.test(rest) && !/[\w/]$/.test(text)) {
      const m = /^https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"*_~]/i.exec(rest);
      const href = m ? safeHref(m[0]) : null;
      if (m && href) {
        flush();
        out.push({ t: "link", href, c: [{ t: "text", v: m[0] }] });
        i += m[0].length;
        continue;
      }
    }
    const d = DELIMS.find(([s]) => rest.startsWith(s));
    if (d) {
      const [s, t] = d;
      const next = src[i + s.length];
      // An opener is followed by non-space; `_` inside a word (snake_case) is text.
      const wordy = s[0] === "_" && /\w/.test(src[i - 1] ?? "");
      if (next && !/\s/.test(next) && !wordy) {
        const end = closing(src, i + s.length, s);
        if (end > 0) {
          flush();
          out.push({ t, c: parseInline(src.slice(i + s.length, end)) });
          i = end + s.length;
          continue;
        }
      }
    }
    text += ch;
    i++;
  }
  flush();
  return out;
}

/** Where `s` closes a span opened just before `from`, skipping code spans; -1 if it does not. */
function closing(src: string, from: number, s: string): number {
  for (let j = from; j < src.length; j++) {
    if (src[j] === "\\") {
      j++;
      continue;
    }
    if (src[j] === "`") {
      const run = /^`+/.exec(src.slice(j))![0];
      const end = src.indexOf(run, j + run.length);
      if (end > 0) {
        j = end + run.length - 1;
        continue;
      }
    }
    if (src.startsWith(s, j) && j > from && !/\s/.test(src[j - 1]!)) {
      // `*` is not the first half of a `**`, and `_` closes only at a word end.
      if (s.length === 1 && src[j + 1] === s) {
        j++;
        continue;
      }
      if (s[0] === "_" && /\w/.test(src[j + s.length] ?? "")) continue;
      return j;
    }
  }
  return -1;
}

/* ---------- blocks ---------- */

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|(\d{1,9})[.)])\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

const cells = (line: string): string[] => {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (s[i] === "|") {
      out.push(cur.trim());
      cur = "";
    } else cur += s[i];
  }
  out.push(cur.trim());
  return out;
};

const startsBlock = (line: string, next: string | undefined) =>
  FENCE.test(line) || HEADING.test(line) || RULE.test(line) || ITEM.test(line) || QUOTE.test(line) || (line.includes("|") && next !== undefined && TABLE_SEP.test(next) && next.includes("-"));

export function parseMarkdown(src: string): Block[] {
  return parseLines(src.replace(/\r\n?/g, "\n").split("\n"));
}

function parseLines(lines: string[]): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1]!;
      const body: string[] = [];
      i++;
      let open = true;
      while (i < lines.length) {
        if (new RegExp(`^ {0,3}${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`).test(lines[i]!)) {
          open = false;
          i++;
          break;
        }
        body.push(lines[i]!);
        i++;
      }
      out.push({ t: "code", lang: fence[2] ?? "", v: body.join("\n"), open });
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      out.push({ t: "heading", level: h[1]!.length as 1, c: parseInline(h[2]!) });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push({ t: "rule" });
      i++;
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) {
      const head = cells(line);
      const align: Align[] = cells(lines[i + 1]!).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : null));
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes("|")) {
        const r = cells(lines[i]!);
        rows.push(head.map((_, k) => parseInline(r[k] ?? "")));
        i++;
      }
      out.push({ t: "table", align: head.map((_, k) => align[k] ?? null), head: head.map((c) => parseInline(c)), rows });
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.trim() && (QUOTE.test(lines[i]!) || !startsBlock(lines[i]!, lines[i + 1]))) {
        body.push(QUOTE.exec(lines[i]!)?.[1] ?? lines[i]!);
        i++;
      }
      out.push({ t: "quote", c: parseLines(body) });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const r = parseList(lines, i);
      out.push(r.block);
      i = r.next;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && (para.length === 0 || !startsBlock(lines[i]!, lines[i + 1]))) {
      para.push(lines[i]!.trim());
      i++;
    }
    out.push({ t: "para", c: parseInline(para.join("\n")) });
  }
  return out;
}

const indentOf = (s: string) => s.replace(/\t/g, "    ").length;

function parseList(lines: string[], from: number): { block: Block; next: number } {
  const first = ITEM.exec(lines[from]!)!;
  const base = indentOf(first[1]!);
  const ordered = first[3] !== undefined;
  const items: string[][] = [];
  let i = from;
  while (i < lines.length) {
    const line = lines[i]!;
    const m = ITEM.exec(line);
    if (m && indentOf(m[1]!) === base && (m[3] !== undefined) === ordered) {
      items.push([m[4]!]);
      i++;
      continue;
    }
    if (!line.trim()) {
      // A blank line ends the list unless the next line continues it (an indented line or another item).
      const nx = lines[i + 1];
      const nm = nx !== undefined ? ITEM.exec(nx) : null;
      if (nx !== undefined && ((nm && indentOf(nm[1]!) >= base && (indentOf(nm[1]!) > base || (nm[3] !== undefined) === ordered)) || (nx.trim() && indentOf(/^\s*/.exec(nx)![0]) > base))) {
        items[items.length - 1]!.push("");
        i++;
        continue;
      }
      break;
    }
    const lead = indentOf(/^\s*/.exec(line)![0]);
    if (lead > base || (!m && !startsBlock(line, lines[i + 1]))) {
      // A deeper line belongs to the item (a nested list or more text); a plain line continues it.
      items[items.length - 1]!.push(line.slice(Math.min(lead, base + 2)));
      i++;
      continue;
    }
    break;
  }
  return { block: { t: "list", ordered, start: ordered ? Number(first[3]) : 1, items: items.map((body) => parseLines(dedent(body))) }, next: i };
}

function dedent(body: string[]): string[] {
  const rest = body.slice(1).filter((l) => l.trim());
  const cut = rest.length ? Math.min(...rest.map((l) => indentOf(/^\s*/.exec(l)![0]))) : 0;
  return [body[0]!, ...body.slice(1).map((l) => l.slice(Math.min(cut, /^\s*/.exec(l)![0].length)))];
}

/**
 * The part of a streaming answer that is safe to render now: what cannot still change its kind of block. A last line
 * that is only a block marker so far ("#", "-", "1.", "``", ">") waits for its first word, and a table row waits
 * until the row below it says whether it is a table, so a heading, list or table does not first flash as a paragraph
 * and then jump to its real shape. Code inside an open fence is never held back.
 */
export function streamingText(src: string): string {
  const lines = src.split("\n");
  let fenced = false;
  for (const line of lines.slice(0, -1)) if (FENCE.test(line)) fenced = !fenced;
  if (fenced) return src;
  let keep = lines.length;
  const last = lines[keep - 1]!;
  if (/^\s{0,3}(#{1,6}|[-*+]|\d{1,9}[.)]?|`{1,2}|~{1,2}|>)?\s*$/.test(last) || /^\s*\|/.test(last)) keep--;
  // A table's header row with nothing yet below it that says it is a table.
  const prev = lines[keep - 1];
  if (keep === lines.length - 1 && prev !== undefined && /^\s*\|/.test(prev) && !/^\s*\|/.test(lines[keep - 2] ?? "")) keep--;
  return keep === lines.length ? src : lines.slice(0, keep).join("\n");
}
