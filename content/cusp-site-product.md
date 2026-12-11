# CUSP site: Use Cases, How It Works, Results, Examples, Integrations

Framer project: the CUSP project (home page `/`).
Framer branching is not on this project's plan, so the edits are on the project's
main. Nothing was published or deployed.

Status: finished.

Source for every claim: the CUSP product doc. Figures
from the worked example are labelled illustrative wherever they appear.

Layout, components, spacing, typography, grid lines and motion are unchanged:
the appear effects, accordion, scroll-driven step variants, cloud scroll
sequence, animated numbers and both tickers all stay. Only copy, images and
ticker contents changed. Every text override on the Tablet and Phone breakpoints
and on the step-component variants was synced to the new copy.

Mockup images were rebuilt as transparent PNGs, the same pixel size as the
template images and in the same visual style (Inter, grey surfaces, pixel icons).
They are rendered from HTML kept outside the
repository.

## Use Cases (`#use-cases`)

| Template element | CUSP content |
| --- | --- |
| Section header tag | use cases |
| Title | Built for both sides / of the trade |
| Subtitle | Providers presell capacity, buyers lock a price below spot, and the market gets a forward price for inference. |
| Accordion 001 "For marketers" | **For providers** (window label FOR PROVIDERS): Cash at sale and committed demand, with no lender. Register an endpoint, post a USDC bond and presell a block of inference: a fixed share of proceeds arrives at sale, and the rest releases from escrow as delivery receipts arrive. |
| Accordion 002 "For founders" | **For buyers**: A price below spot, a throughput floor and an exit through resale. Each claim names a model, a token quantity, a delivery month and a minimum throughput, and unused claims trade on an order book until the delivery window closes. |
| Accordion 003 "For teams" | **For the market**: A traded forward price for inference, which no scraped index provides. CUSP Curve records clearing and resale prices by model and delivery month, built from real prepaid trades. |
| Accordion pixel icons and colours | Unchanged |

## How It Works

The template has three scroll-driven step cards. The six lifecycle steps are
paired into those three cards, so the scroll variants and motion stay as they
are.

| Template element | CUSP content |
| --- | --- |
| Section header tag | how it works |
| Title | Six steps from bond / to settlement |
| Subtitle | Every claim is fully prepaid and physically settled: no leverage, no margin calls, no price oracle in the settlement path. |
| Card 1 (Step 1, Enter your idea) | STEPS 1–2, **Register and sell**: A provider posts a USDC bond and lists a block. A sealed auction sets one clearing price, and buyers pay into escrow. |
| Card 2 (Step 2, Generate content) | STEPS 3–4, **Advance and redeem**: A fixed share goes to the provider at sale. Buyers’ agents spend claims per request, and each batch of delivery receipts releases escrow. |
| Card 3 (Step 3, Refine and publish) | STEPS 5–6, **Resell and settle**: Unused claims trade until the window closes. Then undelivered claims are refunded, the bond pays a penalty and the Score updates. |
| Caption above the mockup (one per variant) | Illustrative block: 1,000M tokens, one delivery month / Escrow releases as receipts arrive / The window closes, then settlement |
| Mockup image, step 1 (prompt UI) | Provider request "Register my endpoint, post a 20% USDC bond and list 1,000M tokens for one delivery month", status "Sealed auction running…", tabs Register / Bond / Sell / Escrow, field "Clearing price: $0.30 per 1M tokens", button "Sealed bid", tag "Illustrative" |
| Mockup image, step 2 (document with chips) | Chips "Advance 30% at sale", "Receipt batch claimed", "Releasing escrow…", with faint logs for sale, redeem, vouchers, delivery and escrow |
| Mockup image, step 3 (editor) | "Settlement: delivery window closed", 100M tokens undelivered, $30 refund from escrow, $15 penalty from the bond, $45 to claim holders, Score updated, "Illustrative values, not quotes", toolbar "Resell 150M" |
| Cloud scroll sequence and gradient | Unchanged |

## Results (`#results`)

This section shows the doc's worked example, labelled illustrative.

| Template element | CUSP content |
| --- | --- |
| Section header tag | results |
| Title | One block, worked through |
| Subtitle | Illustrative values from the CUSP product doc, not quotes: 1,000M tokens of one open-weight model, one delivery month. |
| Left card logo text "Verseo" | CUSP. The mark next to it is unchanged and matches the nav mark another worker set. |
| Left card "Stay in the flow" | **Buyer A’s block**: Buys 600M tokens for $180, uses 450M and resells 150M at $0.33 per 1M. After the 1% resale fee, A receives $49.005. Note: Net cost $130.995, or $0.2911 per 1M tokens used. |
| Button "Start Writing" | Join the pilot (still links to /contact-us) |
| Top card "Ready to Publish" | **Spot $0.40, cleared at $0.30**: Per 1M tokens: 25% below spot, checked with decimal precision. |
| Top card toolbar icons (Bold, Share, Italic, Eraser) | Replaced with pixel icons from the section's own icon set, coloured to match. The editing icons had no CUSP meaning, and an icon's set cannot be changed in place, so each was swapped for a new icon node in the same box. |
| Stat "Less time spent editing −25%" | BELOW SPOT FOR BUYER A, animated 0.0 → 27.2%: A’s net cost per 1M tokens used, after resale, against the $0.40 spot reference. |
| Stat "Brand voice +60%" | ADVANCE AT SALE, animated 0 → 30%: $90 of the $300 reaches the provider at sale. The other $210 waits in escrow for delivery. |
| Bottom card "Content that fits anywhere" | **Bond: 20% of proceeds**: A $60 USDC bond. Miss 100M tokens and holders get $30 from escrow plus a $15 penalty. |
| Ticker of social app logos (9) | Nine figure tiles, each with alt text marked illustrative: $300 sale, $90 advance, $210 escrow, $60 bond, $15 CUSP fee, $285 provider net, $49.005 resale, $45 refund, 27.2% below spot |

## Examples (`#examples`)

| Template element | CUSP content |
| --- | --- |
| Section header tag | examples |
| Title | What CUSP puts / on the record |
| Subtitle | A public Score per provider, a forward Curve from real trades, and a devnet demo that runs the full claim lifecycle. |
| Card 1 "5 Ways AI Saves Time" | **CUSP Score**: A public record per provider: share delivered, uptime, latency and spot check pass rate. A track record cannot be backdated, so logging starts before trading. Tags: Providers / Delivery / Reputation. Caption: Logged before trading starts |
| Card 1 image (social post by "Sarah Chen") | Score card mockup: provider endpoint, the four Score fields as empty bars (the doc gives no values), "Logging starts before trading" |
| Card 2 "Ready To Send" | **CUSP Curve**: Clearing and resale prices by model and delivery month: a forward price for inference built from real prepaid trades. Tags: Forward price / Clearing / Resale. Caption: Built from prepaid trades |
| Card 2 image (email to "Kate Johnson") | Curve mockup: one open-weight model, one delivery month, spot $0.40, clearing $0.30, resale $0.33 per 1M tokens, marked "Illustrative values from the worked example, not quotes" |
| Card 3 "Built For Growth" | **Devnet demo script**: Five steps on devnet: register and bond, auction a block, redeem through an agent, resell the remainder, then miss a delivery and slash. Tags: Devnet / Anchor / LiteSVM. Caption: One full claim lifecycle |
| Card 3 image (product launch with star rating) | Demo mockup: "Devnet demo", Anchor · LiteSVM · Codama, the five steps numbered. No step is marked done, and there are no ratings. |

The invented people (Sarah Chen, Kate Johnson) and the star ratings from the
template images are gone.

## Integrations

| Template element | CUSP content |
| --- | --- |
| Label "Works with your favorite tools" | Built on Solana rails and open standards |
| Logo ticker (Notion, Slack, Framer, Google Docs, Zapier, WordPress) | Text wordmarks in Inter 600 instead of logo images, so no company logo suggests a partnership: Solana Payment Channels, x402, USDC, SPL Token, Anchor, OpenAI-compatible API, LiteSVM, Codama |

Each wordmark sits in its own frame inside the Tool Badge component. The frames
have fixed widths sized to their labels, so nothing is clipped. The ticker speed,
gap and edge fade are unchanged. The six unused LogoCard slot instances were
removed from Tool Badge. The shared LogoCard component is untouched.

## Not mapped or deleted

- Nothing was deleted from the page. All template elements in these five
  sections carry CUSP content.
- The only element removed is the six unused LogoCard slot instances inside
  the Tool Badge component (see Integrations).

## Layout fixes and checks

- How It Works section (`dv5Lyiz0v`): `maxWidth: 100%` was added to clear the
  template's "content inside a full-bleed layout should set a maxWidth" warning.
  It caps nothing, so the full-bleed cloud background is unchanged.
- How It Works scroll background (`P_M15if7u`, `uD0fBB0_Y`): height changed from
  100.15% to 100%. This clears the "positioned outside its parent's clipped
  bounds" warning. The extra 0.15% was already clipped by the parent, so nothing
  visible changed.
- Phone breakpoint: the subtitles of four section headers (Use Cases, How It
  Works, Results, Examples) are overridden without the hard line break. The
  Desktop line breaks left one-word lines at 390 px.
- Results figure tiles: re-rendered with larger labels (v2 assets).
- Diagnostics: none remain in my five sections. The one remaining project
  warning is on Hero (`YXKnmrrTt`), which another worker owns.
- Screenshots checked at Desktop, Tablet and Phone for all five sections. There
  is no clipped text or overflow. The tickers are cut off at the edges by their
  built-in fade, as in the template.
- Not checked: whether the 27.2% counter ends on 27.2%. Screenshots show only
  the animation's start state ("0.0%"), which does show one decimal place.
