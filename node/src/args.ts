/** A tiny argv parser: `--flag value`, `--flag=value`, repeated flags, booleans, and positionals. */
export interface Args {
  _: string[];
  get(name: string): string | undefined;
  all(name: string): string[];
  has(name: string): boolean;
  num(name: string): number | undefined;
  set(name: string, value: string): void;
  delete(name: string): void;
}

export function parseArgs(argv: string[], booleans: string[] = []): Args {
  const pos: string[] = [];
  const kv = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    let value: string;
    if (eq > 0) value = a.slice(eq + 1);
    else if (booleans.includes(name) || i + 1 >= argv.length || argv[i + 1]!.startsWith("--")) value = "true";
    else value = argv[++i]!;
    kv.set(name, [...(kv.get(name) ?? []), value]);
  }
  return {
    _: pos,
    get: (n) => kv.get(n)?.at(-1),
    all: (n) => kv.get(n) ?? [],
    has: (n) => kv.has(n) && kv.get(n)!.at(-1) !== "false",
    set: (n, v) => void kv.set(n, [v]),
    delete: (n) => void kv.delete(n),
    num: (n) => {
      const v = kv.get(n)?.at(-1);
      if (v === undefined) return undefined;
      const x = Number(v);
      if (!Number.isFinite(x)) throw new Error(`--${n} must be a number`);
      return x;
    },
  };
}
