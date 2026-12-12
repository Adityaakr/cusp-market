/**
 * A provider's Solana Agent Registry (8004 on Solana) record on the trust page, in three groups that never mix:
 * - `verified`: what CUSP checked itself. The agent's owner and wallet against the provider's CUSP account, and the
 *   feedback CUSP's own attestor key wrote, each committing to a hash of the outcome it reports.
 * - `selfReported`: the card the provider wrote into its 8004 metadata. Its owner can change it at any time.
 * - `open`: the registry's open reputation. ATOM's tier and score count every reviewer, and anyone can review.
 *
 * Pure functions over the plain-JSON reading the gateway produces (`AgentRegistryReading`, @cusp/sdk/agent-registry).
 */
import type { AgentRegistryReading } from "@cusp/sdk/agent-registry";

import { addr, pct, usd } from "./format";
import type { Provider } from "./types";
import type { TrustFact } from "./trust";

export const TRUST_TIERS = ["Unrated", "Bronze", "Silver", "Gold", "Platinum"] as const;

const where = (r: AgentRegistryReading) => `agent ${addr(r.asset, 6)} on ${r.cluster}`;

export function agentRegistryFacts(r: AgentRegistryReading, p: Provider): { verified: TrustFact[]; selfReported: TrustFact[]; open: TrustFact[] } {
  const a = r.attested;
  const owner: TrustFact =
    r.ownerMatchesProvider === true
      ? { key: "8004-identity", label: "8004 identity", value: `${where(r)} · same owner`, basis: "The agent's owner on the Solana Agent Registry is the key that owns this provider's CUSP account.", source: "registry", hasData: true }
      : {
          key: "8004-identity",
          label: "8004 identity",
          value: r.ownerMatchesProvider === false ? "Owner differs from this provider's" : "Owner not checked",
          basis:
            r.ownerMatchesProvider === false
              ? `The 8004 ${where(r)} is owned by ${addr(r.owner, 6)}, not by this provider's owner, so nothing below is linked to this provider.`
              : "The agent's owner has not been compared with this provider's CUSP account yet.",
          source: "registry",
          hasData: false,
        };
  const linked = r.ownerMatchesProvider === true;
  const verified: TrustFact[] = [
    owner,
    {
      key: "8004-wallet",
      label: "8004 agent wallet",
      value: r.walletIsReceiptSigner ? "A registered receipt key" : r.walletIsReceiptSigner === false ? "Not a receipt key" : "Not checked",
      basis: "Setting the agent wallet needs that key's signature; CUSP compares it with the receipt keys the provider registered on the CUSP program.",
      source: "registry",
      hasData: linked && r.walletIsReceiptSigner === true,
    },
    {
      key: "8004-attested",
      label: "CUSP attestations on 8004",
      value: a.count > 0 ? `${a.count} on chain${a.revoked ? ` · ${a.revoked} revoked` : ""}` : "No data yet",
      basis: "Feedback written by CUSP's attestor key, each committing to a sha256 of the receipts, settlement or miss it reports. Revoked ones do not count.",
      source: "registry",
      hasData: linked && a.count > 0,
    },
    {
      key: "8004-delivered",
      label: "Delivered, per attestations",
      value: a.deliveredShare == null ? "No data yet" : `${pct(a.deliveredShare)} over ${a.deliveryRecords} window${a.deliveryRecords === 1 ? "" : "s"}`,
      basis: "Tokens covered by receipts that verified against the provider's receipt keys, over tokens paid for, averaged over the attested windows.",
      source: "registry",
      hasData: linked && a.deliveredShare != null,
    },
    {
      key: "8004-settled",
      label: "Settled and missed, per attestations",
      value: a.count > 0 ? `${usd(a.settledUsdc)} settled · ${a.misses} miss${a.misses === 1 ? "" : "es"}` : "No data yet",
      basis: "Spot settlements and settled misses CUSP attested, each pointing at its transaction.",
      source: "registry",
      hasData: linked && a.count > 0,
    },
  ];

  const d = r.declared;
  const otherProvider = d.cuspProvider !== undefined && d.cuspProvider !== p.id;
  const selfReported: TrustFact[] = [
    {
      key: "8004-card",
      label: "8004 card",
      value: d.tier || d.lanes?.length ? [d.tier && `tier ${d.tier}`, d.lanes?.length && `${d.lanes.join(" + ")} lanes`].filter(Boolean).join(" · ") : "Not declared",
      basis: otherProvider
        ? `The card names another CUSP provider (${addr(d.cuspProvider, 6)}). Treat it as unrelated.`
        : "Written by the provider into its 8004 metadata; it can change it at any time. CUSP's tier comes from its attestations, not from this.",
      source: "provider",
      hasData: !otherProvider && Boolean(d.tier || d.lanes?.length),
    },
    {
      key: "8004-models",
      label: "Models on the 8004 card",
      value: d.models?.length ? d.models.join(" · ") : "Not declared",
      basis:
        d.models?.length && d.models.some((m) => !p.models.includes(m))
          ? "Includes models this provider has not listed blocks for on CUSP."
          : "Declared in 8004 metadata. Spot checks test model claims; they do not prove them.",
      source: "provider",
      hasData: !otherProvider && Boolean(d.models?.length),
    },
  ];

  const atom = r.atom;
  const open: TrustFact[] = [
    {
      key: "8004-atom",
      label: "ATOM trust tier",
      value: atom ? `${TRUST_TIERS[atom.trustTier] ?? "Unknown"} · quality ${atom.qualityScore.toFixed(0)} · confidence ${atom.confidence.toFixed(0)}` : "ATOM not enabled",
      basis: atom
        ? `Computed on chain by the ATOM engine from ${atom.feedbackCount} reviews by about ${atom.uniqueClients} reviewers, CUSP's attestor among them. Anyone can review, so CUSP does not vouch for it.`
        : "The agent never enabled ATOM, so the registry keeps no aggregate score.",
      source: "open",
      hasData: atom != null && atom.feedbackCount > 0,
    },
    {
      key: "8004-others",
      label: "Other reviews on 8004",
      value: r.others.count ? `${r.others.count} from ${r.others.clients} reviewer${r.others.clients === 1 ? "" : "s"}` : "None",
      basis: "Feedback from keys that are not CUSP's attestor. On chain, but CUSP has not checked what they say.",
      source: "open",
      hasData: r.others.count > 0,
    },
  ];

  return { verified, selfReported, open };
}
