/**
 * Pages keyed by an id from the URL (a model, a provider, a receipt) are one prerendered shell each, served at
 * the `_` id; next.config.ts rewrites every other id to it and the page reads the real id from the browser URL.
 */

/** The id segment the rewrites send to the shell. */
export const SHELL_ID = "_";

/** The last `n` segments of `pathname`, decoded and joined with "/"; null when missing or malformed. */
export function idFromPathname(pathname: string | null | undefined, n = 1): string | null {
  const parts = pathname?.split("/").filter(Boolean) ?? [];
  if (parts.length < n) return null;
  try {
    const id = parts.slice(-n).map(decodeURIComponent).join("/");
    return id.split("/").includes(SHELL_ID) ? null : id;
  } catch {
    return null;
  }
}
