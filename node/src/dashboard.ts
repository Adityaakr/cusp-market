/**
 * Where an operator continues in a browser: the provider dashboard's "Next steps", opened on this provider and this
 * node. The link carries two public keys and nothing else. The CUSP gateway has a site; for another gateway set
 * CUSP_APP_URL, or the CLI names the command instead.
 */
import type { NodeConfig } from "./config";

const CUSP_API = "https://api.cusp.fi";
const CUSP_APP = "https://cusp.fi";

/** The page to register on, or the one to re-price and close offers on. Null for a gateway with no known site. */
export function dashboardUrl(cfg: Pick<NodeConfig, "api" | "provider">, receiptKey?: string | null, page: "register" | "prices" = "register", app = process.env.CUSP_APP_URL): string | null {
  const base = app || (cfg.api.replace(/\/+$/, "") === CUSP_API ? CUSP_APP : null);
  if (!base) return null;
  const q = new URLSearchParams({ provider: cfg.provider, ...(receiptKey ? { node: receiptKey } : {}) });
  return `${base.replace(/\/+$/, "")}/app/provider${page === "prices" ? `/nodes?${q}#prices` : `?${q}#next-steps`}`;
}

/** One line for "what do I do now?": the dashboard link, else the command. */
export function nextSteps(cfg: Pick<NodeConfig, "api" | "provider">, receiptKey?: string | null): string {
  return dashboardUrl(cfg, receiptKey) ?? "cusp-node register --stake 10 --price-in 0.05 --price-out 0.20 (USDC per 1M tokens)";
}
