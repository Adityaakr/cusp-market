/** Display formatting for CUSP amounts. */
import { MILLION } from "./math";

const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd4 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });
const int = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const dec1 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const dec2 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** "$1,234.56". Amounts under a cent show up to 4 decimals. */
export function usd(x: number): string {
  return Math.abs(x) > 0 && Math.abs(x) < 0.01 ? usd4.format(x) : usd2.format(x);
}

/** Compact dollars: "$1.2K", "$3.4M". */
export function usdCompact(x: number): string {
  if (Math.abs(x) >= 1e6) return `$${dec2.format(x / 1e6)}M`;
  if (Math.abs(x) >= 1e4) return `$${dec1.format(x / 1e3)}K`;
  return usd(x);
}

/** Price per 1M tokens: "$0.30". */
export function price(p: number | null | undefined): string {
  if (p == null) return "—";
  return usd4.format(p);
}

/** Token quantity in millions: "1,000M", "0.42M", "12,345 tok". */
export function tokens(t: number): string {
  if (t === 0) return "0";
  if (Math.abs(t) < 10_000) return `${int.format(t)} tok`;
  const m = t / MILLION;
  if (Math.abs(m) >= 100) return `${int.format(m)}M`;
  if (Math.abs(m) >= 1) return `${dec2.format(m)}M`;
  return `${dec2.format(m * 1000)}K`;
}

export function num(n: number): string {
  return int.format(n);
}

export function pct(x: number, digits = 1): string {
  return `${(x * 100).toFixed(digits)}%`;
}

/** "2026-12" -> "Dec 2026" */
export function month(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

/** "Dec 26" short form for chart axes. */
export function monthShort(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  return `${label} ’${String(y).slice(2)}`;
}

/** Shorten an address: "7xKX…9fQa". */
export function addr(a: string | null | undefined, n = 4): string {
  if (!a) return "—";
  return a.length <= n * 2 + 1 ? a : `${a.slice(0, n)}…${a.slice(-n)}`;
}

/** "in 2m 05s", "4m ago". */
export function relTime(at: number, now: number): string {
  const d = Math.round((at - now) / 1000);
  const abs = Math.abs(d);
  let s: string;
  if (abs < 60) s = `${abs}s`;
  else if (abs < 3600) s = `${Math.floor(abs / 60)}m ${String(abs % 60).padStart(2, "0")}s`;
  else if (abs < 86400) s = `${Math.floor(abs / 3600)}h ${Math.floor((abs % 3600) / 60)}m`;
  else s = `${Math.floor(abs / 86400)}d ${Math.floor((abs % 86400) / 3600)}h`;
  return d >= 0 ? `in ${s}` : `${s} ago`;
}

/** "mm:ss" countdown, or "0:00". */
export function countdown(until: number, now: number): string {
  const s = Math.max(0, Math.round((until - now) / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function dateTime(at: number): string {
  return new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
