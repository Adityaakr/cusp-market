/**
 * CUSP pricing (docs/spec.md section 3, devnet constants): providers set their own prices on chain; CUSP adds
 * 2% (fee_bps 200) and 1% accrues to the model's developers (dev_share_bps 100), plus any royalty a claimed
 * developer sets (0 to 10%). The "Example" view prices the illustrative day of traffic in the Results section
 * ($18.00 of provider price); its values are illustrative, not quotes. Devnet runs on test value only.
 * `short` strings are the tablet wording, sized to fit.
 */
import type { PixelTone } from "../market/PixelIcon";

export type Text = { full: string; short?: string };
export type FeeView = "rates" | "example";

export type FeeContent = { subtitle: Text; price: string; bullets: Text[] };

export type FeeCard = {
  title: string;
  tone: PixelTone;
  featured?: boolean;
  views: Record<FeeView, FeeContent>;
};

export const pricingCopy = {
  eyebrow: "pricing",
  titleLines: ["The provider’s price,", "plus 3%"],
  descriptionLines: [
    "Providers post their own prices on chain. CUSP adds 2%, and 1% goes to the model’s developers.",
    "On devnet everything is paid in starter credits and test USDC.",
  ],
  views: [
    { id: "rates", label: "Rates" },
    { id: "example", label: "Example" },
  ] as { id: FeeView; label: string }[],
  badge: "Core fee",
  cta: { label: "Open the app", href: "/app" },
} as const;

export const feeCards: FeeCard[] = [
  {
    title: "Model developers",
    tone: "violet",
    views: {
      rates: {
        subtitle: { full: "Of every request’s spend, to the model’s vault", short: "To the model’s vault" },
        price: "1%",
        bullets: [
          { full: "Accrues from the first settled use", short: "From the first settled use" },
          { full: "Keyed by the weights, so renames do not matter", short: "Keyed by the weights" },
          { full: "Claimed with a signed cusp.json", short: "Claim with cusp.json" },
          { full: "Plus an optional royalty of 0 to 10%", short: "Optional royalty to 10%" },
        ],
      },
      example: {
        subtitle: { full: "1% of $18 of usage, illustrative", short: "1% of $18, illustrative" },
        price: "$0.18",
        bullets: [
          { full: "100M input and 20M output tokens", short: "100M in, 20M out" },
          { full: "Moved to the vault in the daily job", short: "Moved daily" },
          { full: "Checkable against the usage root", short: "Checkable on chain" },
          { full: "Illustrative values, not quotes", short: "Illustrative, not quotes" },
        ],
      },
    },
  },
  {
    title: "CUSP fee",
    tone: "green",
    featured: true,
    views: {
      rates: {
        subtitle: { full: "On top of the provider’s price, paid by the buyer", short: "Paid by the buyer" },
        price: "2%",
        bullets: [
          { full: "No subscription and no minimum", short: "No subscription" },
          { full: "Failed or empty completions cost $0", short: "Failures cost $0" },
          { full: "Shown per endpoint before you call", short: "Shown before you call" },
          { full: "Providers keep 100% of their price", short: "Providers keep 100%" },
        ],
      },
      example: {
        subtitle: { full: "2% of $18 of usage, illustrative", short: "2% of $18, illustrative" },
        price: "$0.36",
        bullets: [
          { full: "Qwen3 8B at $0.10 and $0.40 per 1M", short: "$0.10 and $0.40 per 1M" },
          { full: "The buyer pays $18.54 in total", short: "Buyer pays $18.54" },
          { full: "Every response carries a receipt", short: "A receipt per response" },
          { full: "Illustrative values, not quotes", short: "Illustrative, not quotes" },
        ],
      },
    },
  },
  {
    title: "Providers",
    tone: "yellow",
    views: {
      rates: {
        subtitle: { full: "Of their posted price, to the serving provider", short: "To the serving provider" },
        price: "100%",
        bullets: [
          { full: "Prices per 1M input, output and cached tokens", short: "Per 1M tokens, by type" },
          { full: "Posted on chain, billed at that version", short: "Posted on chain" },
          { full: "A voucher after every checked response", short: "Paid per checked response" },
          { full: "Settle the channel whenever you like", short: "Settle any time" },
        ],
      },
      example: {
        subtitle: { full: "To the providers that served it, illustrative", short: "To providers, illustrative" },
        price: "$18",
        bullets: [
          { full: "$10 for input, $8 for output", short: "$10 input, $8 output" },
          { full: "Split across the endpoints used", short: "Split across endpoints" },
          { full: "Nothing for a failed check", short: "Nothing for a failed check" },
          { full: "Illustrative values, not quotes", short: "Illustrative, not quotes" },
        ],
      },
    },
  },
];
