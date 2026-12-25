/** The chat's Markdown: what models write renders as structure, and nothing in an answer becomes HTML or a script link. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseInline, parseMarkdown, safeHref, streamingText, type Block, type Inline } from "./markdown.ts";

const text = (c: Inline[]): string => c.map((n) => (n.t === "text" || n.t === "code" ? n.v : n.t === "br" ? "\n" : text(n.c))).join("");

test("markdown: a Qwen3 answer (headings, bold labels, bullets, rules) becomes structure, not asterisks", () => {
  const b = parseMarkdown(`Here are **10 original ideas**:

---

### **1. AI-Powered "Creative Co-Creation" Platform**
**Concept**: A tool where users collaborate with AI.
**How it works**:
- Monitors **social media** for patterns.
- Connects users with *hotlines*.
  - nested point

1. first
2. second`);
  assert.deepEqual(b.map((x) => x.t), ["para", "rule", "heading", "para", "list", "list"]);
  const h = b[2] as Extract<Block, { t: "heading" }>;
  assert.equal(h.level, 3);
  assert.equal(h.c[0]!.t, "strong");
  const p = b[3] as Extract<Block, { t: "para" }>;
  assert.deepEqual(p.c.map((n) => n.t), ["strong", "text", "br", "strong", "text"], "a single newline is a line break");
  const ul = b[4] as Extract<Block, { t: "list" }>;
  assert.equal(ul.ordered, false);
  assert.equal(ul.items.length, 2);
  assert.equal(ul.items[1]![1]!.t, "list", "an indented bullet nests");
  const ol = b[5] as Extract<Block, { t: "list" }>;
  assert.equal(ol.ordered, true);
  assert.equal(ol.items.length, 2);
  assert.equal(text((b[0] as Extract<Block, { t: "para" }>).c), "Here are 10 original ideas:");
});

test("markdown: fenced code keeps its text and language, and an open fence (still streaming) is code", () => {
  const b = parseMarkdown("Run this:\n\n```ts\nconst a = 1 * 2;\n**not bold**\n```\nafter");
  assert.deepEqual(b[1], { t: "code", lang: "ts", v: "const a = 1 * 2;\n**not bold**", open: false });
  assert.equal(b[2]!.t, "para");
  const s = parseMarkdown("```py\nprint(1)");
  assert.deepEqual(s, [{ t: "code", lang: "py", v: "print(1)", open: true }]);
});

test("markdown: tables with alignment, escaped pipes and short rows", () => {
  const b = parseMarkdown("| Model | Price |\n|:---|---:|\n| qwen | 0.05 |\n| a \\| b |");
  const t = b[0] as Extract<Block, { t: "table" }>;
  assert.equal(t.t, "table");
  assert.deepEqual(t.align, ["left", "right"]);
  assert.deepEqual(t.head.map(text), ["Model", "Price"]);
  assert.deepEqual(t.rows.map((r) => r.map(text)), [["qwen", "0.05"], ["a | b", ""]]);
});

test("markdown: inline code, emphasis, strikethrough, snake_case and escapes", () => {
  assert.deepEqual(parseInline("use `a*b` and **bold _it_** ~~old~~"), [
    { t: "text", v: "use " },
    { t: "code", v: "a*b" },
    { t: "text", v: " and " },
    { t: "strong", c: [{ t: "text", v: "bold " }, { t: "em", c: [{ t: "text", v: "it" }] }] },
    { t: "text", v: " " },
    { t: "del", c: [{ t: "text", v: "old" }] },
  ]);
  assert.deepEqual(parseInline("max_tokens and snake_case_name"), [{ t: "text", v: "max_tokens and snake_case_name" }]);
  assert.deepEqual(parseInline("2 * 3 * 4"), [{ t: "text", v: "2 * 3 * 4" }]);
  assert.deepEqual(parseInline("\\*not em\\*"), [{ t: "text", v: "*not em*" }]);
  assert.deepEqual(parseInline("**unclosed"), [{ t: "text", v: "**unclosed" }]);
});

test("markdown: links only to http(s) and mailto; HTML stays text", () => {
  assert.deepEqual(parseInline("[docs](https://cusp.fi/docs)"), [{ t: "link", href: "https://cusp.fi/docs", c: [{ t: "text", v: "docs" }] }]);
  assert.deepEqual(parseInline("[x](javascript:alert(1))"), [{ t: "text", v: "x" }], "a script link keeps its text, loses the link");
  assert.deepEqual(parseInline("[x](data:text/html,hi)"), [{ t: "text", v: "x" }]);
  assert.deepEqual(parseInline("[x](/relative)"), [{ t: "text", v: "x" }]);
  assert.deepEqual(parseInline("see https://cusp.fi/app."), [{ t: "text", v: "see " }, { t: "link", href: "https://cusp.fi/app", c: [{ t: "text", v: "https://cusp.fi/app" }] }, { t: "text", v: "." }]);
  assert.deepEqual(parseInline('<img src=x onerror="alert(1)"> <script>bad()</script>'), [{ t: "text", v: '<img src=x onerror="alert(1)"> <script>bad()</script>' }]);
  assert.equal(safeHref("JAVASCRIPT:alert(1)"), null);
  assert.equal(safeHref(" https://example.com/a b"), "https://example.com/a%20b");
  assert.equal(safeHref("mailto:hi@example.com"), "mailto:hi@example.com");
});

test("markdown: quotes, headings levels, and a list that continues over a blank line", () => {
  const b = parseMarkdown("> quoted **line**\n> more\n\n# H1\n###### H6\n\n- a\n\n- b\nend para");
  assert.equal(b[0]!.t, "quote");
  assert.equal((b[0] as Extract<Block, { t: "quote" }>).c[0]!.t, "para");
  assert.deepEqual(b.slice(1, 3).map((x) => (x as Extract<Block, { t: "heading" }>).level), [1, 6]);
  const l = b[3] as Extract<Block, { t: "list" }>;
  assert.equal(l.items.length, 2);
});

test("markdown: a streaming answer holds back only a last line whose kind of block is still unknown", () => {
  assert.equal(streamingText("Hello wor"), "Hello wor", "plain text streams as it comes");
  assert.equal(streamingText("Intro\n\n##"), "Intro\n", "a bare heading marker waits for its words");
  assert.equal(streamingText("Intro\n\n## Wh"), "Intro\n\n## Wh");
  assert.equal(streamingText("Steps:\n1."), "Steps:", "a bare list number waits");
  assert.equal(streamingText("Steps:\n-"), "Steps:");
  assert.equal(streamingText("Steps:\n- one"), "Steps:\n- one");
  assert.equal(streamingText("Look\n``"), "Look", "a fence being typed waits");
  assert.equal(streamingText("A table:\n| a | b"), "A table:", "a table row waits for its line to end");
  assert.equal(streamingText("A table:\n| a | b |\n"), "A table:", "a header row waits for the row that makes it a table");
  assert.equal(streamingText("A table:\n| a | b |\n| -"), "A table:");
  assert.equal(streamingText("A table:\n| a | b |\n| - | - |\n| 1"), "A table:\n| a | b |\n| - | - |", "once it is a table, rows show as they end");
  assert.equal(streamingText("```ts\nconst a = 1\n#"), "```ts\nconst a = 1\n#", "inside an open fence nothing is held");
  assert.equal(streamingText("```\nx\n```\n#"), "```\nx\n```", "after a closed fence markers wait again");
  const done = "Intro\n\n| a | b |\n| - | - |\n| 1 | 2 |";
  assert.deepEqual(parseMarkdown(streamingText(done + "\n")).map((b) => b.t), ["para", "table"]);
});
