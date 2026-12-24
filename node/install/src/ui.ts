/**
 * Terminal prompts that work under `curl … | sh`: there stdin is the script, so questions go to /dev/tty. With no
 * terminal at all (CI, Docker, `--yes`), every question takes its default.
 */
import { createReadStream, createWriteStream, openSync, closeSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";

export interface Ui {
  interactive: boolean;
  say(line?: string): void;
  step(title: string): void;
  ok(line: string): void;
  warn(line: string): void;
  ask(question: string, def: string): Promise<string>;
  confirm(question: string, def: boolean): Promise<boolean>;
  choose<T>(question: string, options: { label: string; value: T }[], defIndex: number): Promise<T>;
  close(): void;
}

const color = (code: number, s: string, on: boolean) => (on ? `\x1b[${code}m${s}\x1b[0m` : s);

function openTty(): { input: Readable; output: Writable } | null {
  if (process.platform === "win32") return null;
  try {
    closeSync(openSync("/dev/tty", "r+"));
    return { input: createReadStream("/dev/tty"), output: createWriteStream("/dev/tty") };
  } catch {
    return null;
  }
}

/** `stderr`: progress goes to stderr, so stdout carries only a machine-readable result (--json). */
export function terminalUi(opts: { yes?: boolean; stderr?: boolean } = {}): Ui {
  const stream = opts.stderr ? process.stderr : process.stdout;
  const tty = opts.yes ? null : process.stdin.isTTY ? { input: process.stdin, output: stream } : openTty();
  const colors = !!stream.isTTY && !process.env.NO_COLOR;
  const rl = tty ? createInterface({ input: tty.input, output: tty.output, terminal: true }) : null;
  const out = (s: string) => stream.write(s + "\n");

  const ui: Ui = {
    interactive: !!rl,
    say: (line = "") => out(line),
    step: (title) => out("\n" + color(1, `==> ${title}`, colors)),
    ok: (line) => out(color(32, "  ✓ ", colors) + line),
    warn: (line) => out(color(33, "  ! ", colors) + line),
    async ask(question, def) {
      if (!rl) return def;
      const a = (await rl.question(`  ${question}${def ? ` [${def}]` : ""}: `)).trim();
      return a || def;
    },
    async confirm(question, def) {
      if (!rl) return def;
      const a = (await rl.question(`  ${question} ${def ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase();
      return a ? a.startsWith("y") : def;
    },
    async choose(question, options, defIndex) {
      if (!rl) return options[defIndex].value;
      out(`  ${question}`);
      options.forEach((o, i) => out(`    ${i + 1}) ${o.label}${i === defIndex ? "  (recommended)" : ""}`));
      for (;;) {
        const a = (await rl.question(`  Choose 1-${options.length} [${defIndex + 1}]: `)).trim();
        if (!a) return options[defIndex].value;
        const n = Number(a);
        if (Number.isInteger(n) && n >= 1 && n <= options.length) return options[n - 1].value;
      }
    },
    close: () => {
      rl?.close();
      if (tty && tty.input !== process.stdin) (tty.input as ReturnType<typeof createReadStream>).destroy();
    },
  };
  return ui;
}

/** A scripted Ui for tests: answers come from a queue, output is captured. */
export function scriptedUi(answers: string[] = []): Ui & { lines: string[] } {
  const lines: string[] = [];
  const next = (def: string) => {
    const a = answers.shift();
    return a === undefined || a === "" ? def : a;
  };
  return {
    lines,
    interactive: answers.length > 0,
    say: (l = "") => lines.push(l),
    step: (t) => lines.push(`==> ${t}`),
    ok: (l) => lines.push(`ok ${l}`),
    warn: (l) => lines.push(`warn ${l}`),
    ask: async (_q, def) => next(def),
    confirm: async (_q, def) => {
      const a = next(def ? "y" : "n");
      return a.toLowerCase().startsWith("y");
    },
    choose: async (_q, options, defIndex) => {
      const a = next(String(defIndex + 1));
      return options[Number(a) - 1]?.value ?? options[defIndex].value;
    },
    close: () => {},
  };
}
