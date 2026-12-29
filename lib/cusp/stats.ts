/** Words and small sums for the figures of GET /v1/stats (components/stats). */
import type { MovedKey, PayMode, Split, StatsBody, WalletType } from "./stats-types";

export type RangeKey = keyof StatsBody["ranges"];
export const RANGES: { key: RangeKey; label: string }[] = [
  { key: "all", label: "All time" },
  { key: "30d", label: "30 days" },
  { key: "7d", label: "7 days" },
];

export const both = (s: Split): number => s.users + s.cusp;

/** The top of a count axis: a round number at or above `max` that halves to a whole one. */
export function axisTop(max: number): number {
  if (max <= 2) return 2;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 4, 6, 8, 10].map((m) => m * p).find((t) => t >= max && t % 2 === 0) ?? 10 * p;
}

/** What each kind of transaction is called. The program's own names are in api/src/stats/chain.ts. */
const KINDS: Record<string, string> = {
  accept_admin: "Admin change accepted",
  add_receipt_key: "Receipt key added",
  add_stake: "Stake added",
  allow_stake_mint: "Stake coin allowed",
  anchor_epoch: "Receipts anchored",
  attest_model_claim: "Model claim attested",
  challenge_model_claim: "Model claim challenged",
  close_offer: "Offer closed",
  correct_model: "Model entry corrected",
  disallow_stake_mint: "Stake coin removed",
  distribute_pool: "Model fund distributed",
  finalize_model_claim: "Model claim finalized",
  fund_dev_vaults: "Developer vaults funded",
  init_config: "Program set up",
  post_score: "Provider score posted",
  program: "Program deployed or upgraded",
  propose_admin: "Admin change proposed",
  register_model: "Model registered",
  register_provider: "Provider registered",
  remove_receipt_key: "Receipt key removed",
  request_unstake: "Unstake requested",
  resolve_model_claim: "Model claim resolved",
  set_leg2_channel: "Provider channel set",
  set_paused: "Program paused or resumed",
  set_provider_status: "Provider status changed",
  set_role: "Operator role set",
  set_royalty: "Royalty set",
  set_usdc_mint: "USDC coin set",
  sweep_unclaimed: "Unclaimed share swept",
  update_config: "Settings updated",
  update_provider: "Provider updated",
  upsert_offer: "Price offer posted",
  withdraw_royalty: "Royalty withdrawn",
  withdraw_stake: "Stake withdrawn",
  deposit: "Credit top-up",
  channel_opened: "Payment channel opened",
  channel_settled: "Payment channel settled",
  channel_distributed: "Payment channel paid out",
  channel_closed: "Payment channel closed",
  provider_grant: "Provider starter grant",
  referral_payout: "Referral reward paid",
  unread: "Not opened yet",
  unknown: "Could not be read",
};
/** An unlisted kind reads as its own name: "set_new_thing" is "Set new thing". */
export const kindWords = (kind: string): string => KINDS[kind] ?? (kind.charAt(0).toUpperCase() + kind.slice(1)).replace(/_/g, " ");

export const MOVED: Record<MovedKey, string> = {
  deposits: "Credit top-ups",
  buyers_settled: "Settled from buyers’ channels",
  provider_channels: "Put into channels that pay providers",
  providers_paid: "Paid out to providers",
  stakes: "Provider stakes",
  dev_vaults: "Model developers’ vaults",
  provider_grants: "Provider starter grants",
  referral_payouts: "Referral rewards",
};

export const PAY: Record<PayMode, string> = { credits: "Credits", x402: "x402, no account", channel: "Payment channel" };

export const WALLET_NAMES: Record<WalletType, string> = {
  phantom: "Phantom",
  solflare: "Solflare",
  backpack: "Backpack",
  nightly: "Nightly",
  passkey: "CUSP passkey wallet",
  browser: "CUSP browser wallet",
  email: "Email",
  other: "Another wallet",
};

/** The wallet adapter's name as the gateway counts it. */
export function walletTypeOf(adapter: string | null | undefined): WalletType {
  const n = (adapter ?? "").toLowerCase();
  if (n === "cusp passkey wallet") return "passkey";
  if (n === "cusp browser wallet") return "browser";
  if (n === "cusp account" || n === "privy") return "email";
  return (["phantom", "solflare", "backpack", "nightly"] as const).find((t) => n.startsWith(t)) ?? "other";
}

export const STATUS_WORDS: Record<string, string> = { house: "Run by CUSP", unregistered: "Not registered" };
