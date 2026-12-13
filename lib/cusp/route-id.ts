/**
 * Block and provider pages are one prerendered shell each, at `/app/blocks/_` and `/app/providers/_`;
 * next.config.ts rewrites every other id to it and components/app/ShellRoute.tsx reads the id from the URL.
 */

/** The id segment the rewrites send to the shell. */
export const SHELL_ID = "_";

/** The last segment of `pathname`, decoded; null when it is missing or malformed. */
export function idFromPathname(pathname: string | null | undefined): string | null {
  const last = pathname?.split("/").filter(Boolean).pop();
  if (!last) return null;
  try {
    return decodeURIComponent(last);
  } catch {
    return null;
  }
}
