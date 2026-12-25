/** Display formatting for the app. Money arrives as micro-USDC (strings or numbers) or as USDC decimal strings. */

const int = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const dec1 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const dec2 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** Micro-USDC to USDC, as a number. */
export function fromMicro(v: string | number | bigint | null | undefined): number {
  if (v == null || v === "") return 0;
  return Number(v) / 1e6;
}

/** "1.2345 USDC". Small amounts keep up to 6 decimals, large ones 2. */
export function usdc(x: number, opts: { unit?: boolean } = {}): string {
  const abs = Math.abs(x);
  const digits = abs === 0 ? 2 : abs < 0.01 ? 6 : abs < 1 ? 4 : 2;
  const s = x.toLocaleString("en-US", { minimumFractionDigits: Math.min(2, digits), maximumFractionDigits: digits });
  return opts.unit === false ? s : `${s} USDC`;
}

/** Micro-USDC straight to "0.0031 USDC". */
export function microUsdc(v: string | number | bigint | null | undefined, opts: { unit?: boolean } = {}): string {
  return usdc(fromMicro(v), opts);
}

/**
 * A credit balance to the micro-USDC: "4.999871", "5.00", "12.50". Never rounded, so a spend of a few micro-USDC
 * still shows: rounding 4.999871 to "5.00" made it look as if nothing was billed. Trailing zeros are dropped down to
 * two decimals. Takes USDC as a number (what an animated figure passes) and works in whole micro-USDC.
 */
export function credits(x: number, opts: { unit?: boolean } = {}): string {
  const m = Math.round(x * 1e6);
  const a = Math.abs(m);
  const frac = String(a % 1e6).padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  const s = `${m < 0 ? "-" : ""}${int.format(Math.floor(a / 1e6))}.${frac}`;
  return opts.unit === false ? s : `${s} USDC`;
}

/** Micro-USDC straight to an exact credit balance (see `credits`). */
export function microCredits(v: string | number | bigint | null | undefined, opts: { unit?: boolean } = {}): string {
  return credits(fromMicro(v), opts);
}

/** A per-1M-token price as "$0.18", keeping precision for sub-cent prices. */
export function perM(p: string | number | null | undefined): string {
  if (p == null || p === "") return "—";
  const n = Number(p);
  if (!Number.isFinite(n)) return "—";
  if (n === 0) return "$0";
  return `$${n < 0.01 ? n.toPrecision(2) : n < 1 ? n.toFixed(n < 0.1 ? 4 : 3).replace(/0+$/, "").replace(/\.$/, "") : n.toFixed(2)}`;
}

/** Token counts: "940", "12.4K", "3.1M", "1.2B". */
export function tokens(t: number | null | undefined): string {
  if (t == null) return "—";
  const a = Math.abs(t);
  if (a < 10_000) return int.format(t);
  if (a < 1e6) return `${dec1.format(t / 1e3)}K`;
  if (a < 1e9) return `${dec2.format(t / 1e6)}M`;
  return `${dec2.format(t / 1e9)}B`;
}

export function num(n: number | null | undefined): string {
  return n == null ? "—" : int.format(n);
}

export function pct(x: number | null | undefined, digits = 1): string {
  return x == null ? "—" : `${(x * 100).toFixed(digits)}%`;
}

/** Score in basis points as "95.7". */
export function score(bps: number | null | undefined): string {
  return bps == null ? "—" : (bps / 100).toFixed(1);
}

export function ms(v: number | null | undefined): string {
  if (v == null) return "—";
  return v >= 10_000 ? `${dec1.format(v / 1000)} s` : `${int.format(v)} ms`;
}

export function tps(v: number | null | undefined): string {
  return v == null ? "—" : `${int.format(v)} tok/s`;
}

/** A community model's speed in words and numbers: "Slow: ~4.2 tokens/s". */
export function speedWords(s: { tps_p50: number; label?: string } | null | undefined): string {
  if (!s) return "Not measured";
  const n = `~${s.tps_p50 < 10 ? dec1.format(s.tps_p50) : int.format(s.tps_p50)} tokens/s`;
  return s.label ? `${s.label}: ${n}` : n;
}

export function gigabytes(bytes: number | null | undefined): string {
  return bytes == null ? "not stated" : bytes < 1e8 ? `${dec1.format(bytes / 1e6)} MB` : `${dec1.format(bytes / 1e9)} GB`;
}

export function contextLen(n: number | null | undefined): string {
  if (n == null) return "—";
  return n >= 1024 ? `${int.format(Math.round(n / 1024))}K` : int.format(n);
}

/** Shorten an address: "7xKX…9fQa". */
export function addr(a: string | null | undefined, n = 4): string {
  if (!a) return "—";
  return a.length <= n * 2 + 1 ? a : `${a.slice(0, n)}…${a.slice(-n)}`;
}

/** "4m ago", "in 2h 05m". */
export function relTime(at: number, now: number): string {
  const d = Math.round((at - now) / 1000);
  const abs = Math.abs(d);
  let s: string;
  if (abs < 45) return d >= 0 ? "in a moment" : "just now";
  if (abs < 3600) s = `${Math.round(abs / 60)}m`;
  else if (abs < 86400) s = `${Math.floor(abs / 3600)}h ${String(Math.floor((abs % 3600) / 60)).padStart(2, "0")}m`;
  else s = `${Math.floor(abs / 86400)}d`;
  return d >= 0 ? `in ${s}` : `${s} ago`;
}

/** relTime for something that already happened: the server's clock can run a little ahead of the browser's. */
export const agoTime = (at: number, now: number): string => relTime(Math.min(at, now - 1000), now);

export function dateTime(at: number): string {
  return new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** The time an anchor covers: receipts are posted for an hour, usage and scores for a whole UTC day. */
export function anchorPeriod(kind: "receipts" | "usage" | "score", epoch: number): string {
  return kind === "receipts" ? dateTime(epoch * 3_600_000) : `${day(new Date(epoch * 86_400_000).toISOString().slice(0, 10))}, whole day UTC`;
}

/** "Dec 23" for a YYYY-MM-DD day. */
export function day(d: string): string {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** Hex shortened for display: "1b5a35…c95e". */
export function hexShort(h: string | null | undefined, n = 6): string {
  if (!h) return "—";
  return h.length <= n * 2 + 1 ? h : `${h.slice(0, n)}…${h.slice(-4)}`;
}

/**
 * A model description as shown in the app: the developer is named by the model id, so a description that opens with
 * the developer's name ("Acme's open-weight 21B…") starts at the model itself.
 */
export function plainDescription(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  const t = text.replace(/\bOpenAI['’]s\s+/g, "").replace(/\bOpenAI\b/g, "its developer").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}
