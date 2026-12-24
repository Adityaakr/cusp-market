/**
 * The fixed quality set: questions with known answers, and deterministic graders. No model judges another model here,
 * so the same reply always gets the same grade.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type Grader =
  /** The last number in the reply equals `value`. */
  | { type: "number"; value: number }
  /** Every group has at least one phrase in the reply, and no `none` phrase appears. */
  | { type: "facts"; all: string[][]; none?: string[] }
  /** Exactly one of the options appears in the reply, and it is `value`. */
  | { type: "choice"; value: string; options: string[] }
  /** The items all appear, in this order. */
  | { type: "sequence"; items: string[] }
  /** The reply is (or contains one) JSON object with these values. */
  | { type: "json"; equals: Record<string, string | number | boolean> };

export interface Question {
  id: string;
  /** Document the question is about, or null for a stand-alone question. */
  doc: string | null;
  split: "tune" | "holdout";
  exception: boolean;
  maxTokens: number;
  question: string;
  grader: Grader;
  answer: string;
  wrong: string;
}

export interface QualitySet {
  v: 1;
  name: string;
  questions: Question[];
}

export const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), "../data");
const DOCS = ["returns", "runbook", "travel"] as const;
/** All documents together: the long shared prefix that agent fan-out jobs read. */
export const HANDBOOK = "handbook";

const norm = (s: string) => s.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u2010-\u2014\u2212]/g, "-").replace(/\s+/g, " ").trim();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Position of `phrase` as whole words, or -1. */
function find(text: string, phrase: string, from = 0): number {
  const re = new RegExp(`(?<![a-z0-9])${escape(norm(phrase))}(?![a-z0-9])`, "g");
  re.lastIndex = from;
  return re.exec(text)?.index ?? -1;
}

export function numbersIn(s: string): number[] {
  return [...s.replace(/(\d),(?=\d{3}(?!\d))/g, "$1").matchAll(/(?<![\w.])-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
}

function jsonObject(s: string): Record<string, unknown> | null {
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const v = JSON.parse(s.slice(a, b + 1)) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Whether a reply is correct. An empty or missing reply is wrong. */
export function grade(g: Grader, reply: string | null | undefined): boolean {
  if (!reply?.trim()) return false;
  const text = norm(reply);
  switch (g.type) {
    case "number": {
      const last = numbersIn(text).at(-1);
      return last !== undefined && Math.abs(last - g.value) < 1e-9;
    }
    case "facts":
      return g.all.every((group) => group.some((p) => find(text, p) >= 0)) && !(g.none ?? []).some((p) => find(text, p) >= 0);
    case "choice": {
      const seen = g.options.filter((o) => find(text, o) >= 0);
      return seen.length === 1 && norm(seen[0]!) === norm(g.value);
    }
    case "sequence": {
      let from = 0;
      for (const item of g.items) {
        const at = find(text, item, from);
        if (at < 0) return false;
        from = at + 1;
      }
      return true;
    }
    case "json": {
      const o = jsonObject(reply);
      if (!o) return false;
      return Object.entries(g.equals).every(([k, v]) => (typeof v === "string" ? typeof o[k] === "string" && norm(o[k] as string) === norm(v) : o[k] === v));
    }
  }
}

export interface LoadedQuality {
  set: QualitySet;
  byId: Map<string, Question>;
  docs: Map<string, string>;
  /** sha256 over the questions and documents: runs with different hashes are not comparable. */
  hash: string;
}

export function loadQuality(dir = DATA_DIR): LoadedQuality {
  const raw = readFileSync(join(dir, "quality.v1.json"), "utf8");
  const set = JSON.parse(raw) as QualitySet;
  const docs = new Map<string, string>(DOCS.map((d) => [d, readFileSync(join(dir, "docs", `${d}.md`), "utf8").trim()]));
  const h = createHash("sha256").update(raw);
  for (const d of DOCS) h.update(`\n${d}\n${docs.get(d)!}`);
  docs.set(HANDBOOK, DOCS.map((d) => docs.get(d)!).join("\n\n"));
  return { set, byId: new Map(set.questions.map((q) => [q.id, q])), docs, hash: h.digest("hex") };
}
