/** How an endpoint's place in routing reads on screen: one word, its colour, and the gateway's reason as a sentence. */
import type { ApiEndpoint } from "./api-types";

export interface RouteState {
  label: "routable" | "not routed" | "offline" | "suspended";
  /** Only an endpoint that gets traffic may read as healthy. */
  tone: "green" | "yellow" | "neutral" | "red";
  reason: string | null;
}

/** The label already says "not routed", and "(see `name`)" points at a check in the operator's own report. */
export function reasonText(reason: string | null): string | null {
  const s = (reason ?? "").replace(/^not routed:\s*/i, "").replace(/\s*\(see `[^`]*`\)/g, "").trim();
  if (!s) return null;
  const t = s[0]!.toUpperCase() + s.slice(1);
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

export function routeState(e: Pick<ApiEndpoint, "routable" | "connected" | "status" | "reason">): RouteState {
  const reason = reasonText(e.reason);
  if (e.routable) return { label: "routable", tone: "green", reason };
  if (e.status === "suspended") return { label: "suspended", tone: "red", reason };
  if (!e.connected) return { label: "offline", tone: "neutral", reason };
  return { label: "not routed", tone: "yellow", reason };
}
