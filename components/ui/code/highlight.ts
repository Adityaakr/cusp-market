/**
 * A small syntax highlighter for the site's code samples (ts, js, py, sh, json). It splits a line into tokens with
 * one regular expression per language; anything it does not recognise stays plain text. No dependencies, so it runs
 * on the server and in the browser and adds nothing to the bundle beyond this file.
 */
export type TokenKind = "plain" | "keyword" | "string" | "comment" | "number" | "property" | "fn" | "flag" | "var";
export type Token = { kind: TokenKind; text: string };

const KEYWORDS: Record<string, string[]> = {
  ts: ["import", "from", "export", "const", "let", "var", "await", "async", "function", "return", "new", "as", "if", "else", "for", "of", "in", "true", "false", "null", "undefined", "type", "interface", "process"],
  py: ["from", "import", "def", "return", "if", "else", "for", "in", "as", "with", "True", "False", "None", "print", "await", "async"],
  sh: ["export", "cd", "git", "npm", "npx", "curl", "claude", "bash", "sh", "echo", "sudo"],
  json: ["true", "false", "null"],
};

const lang = (l: string) => (l === "js" || l === "tsx" || l === "typescript" ? "ts" : l === "python" ? "py" : l === "bash" || l === "shell" ? "sh" : l);

const RULES: Record<string, RegExp> = {
  ts: /(\/\/.*$)|(`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b\d[\d_.]*\b)|([A-Za-z_$][\w$]*)(?=\s*:)|([A-Za-z_$][\w$]*)(?=\()|([A-Za-z_$][\w$]*)/gm,
  py: /(#.*$)|("""[\s\S]*?"""|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b\d[\d_.]*\b)|([A-Za-z_][\w]*)(?==)|([A-Za-z_][\w]*)(?=\()|([A-Za-z_][\w]*)/gm,
  sh: /((?:^|\s)#.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\$\w+|\$\{[^}]+\})|(\s--?[\w-]+)|(\b\d+\b)|([A-Za-z_][\w.-]*)/gm,
  json: /("(?:\\.|[^"\\])*")(?=\s*:)|("(?:\\.|[^"\\])*")|(-?\b\d[\d.eE+-]*\b)|(\btrue\b|\bfalse\b|\bnull\b)/gm,
};

export function highlightLine(line: string, language: string): Token[] {
  const l = lang(language);
  const re = RULES[l];
  if (!re) return [{ kind: "plain", text: line }];
  const kw = new Set(KEYWORDS[l] ?? []);
  const out: Token[] = [];
  let last = 0;
  re.lastIndex = 0;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    if (m[0] === "") {
      re.lastIndex++;
      continue;
    }
    if (m.index > last) out.push({ kind: "plain", text: line.slice(last, m.index) });
    let kind: TokenKind = "plain";
    if (l === "json") {
      kind = m[1] ? "property" : m[2] ? "string" : m[3] ? "number" : "keyword";
    } else if (l === "sh") {
      kind = m[1] ? "comment" : m[2] ? "string" : m[3] ? "var" : m[4] ? "flag" : m[5] ? "number" : kw.has(m[6] ?? "") ? "keyword" : "plain";
    } else {
      const word = m[4] ?? m[5] ?? m[6] ?? "";
      kind = m[1]
        ? "comment"
        : m[2]
          ? "string"
          : m[3]
            ? "number"
            : kw.has(word)
              ? "keyword"
              : m[4]
                ? "property"
                : m[5]
                  ? "fn"
                  : "plain";
    }
    out.push({ kind, text: m[0] });
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push({ kind: "plain", text: line.slice(last) });
  return out;
}
