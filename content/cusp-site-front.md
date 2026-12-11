# CUSP site: front sections (Nav, Hero, Logos, Problem, Features, Final CTA, Footer, metadata)

Framer project: the CUSP project (edited on `main`; branching is unavailable on this plan).
Source of every claim: the CUSP product doc.

Status: complete. Nothing was published or deployed.

Only content was changed: copy, labels, links, logo images and visibility. The template's layout, spacing, components, typography, effects and motion are unchanged. Copy was applied to the Desktop primary and carried over to the Tablet and Phone replicas or variants wherever they had their own text overrides.

## Navigation component (`KwDT6UVED`, all 5 variants)

| Template element | CUSP content |
| --- | --- |
| Logo text "Verseo" | CUSP |
| Product → `/#features` | Mechanism → `/#features` |
| Use Cases → `/#use-cases` | unchanged (section owned by another worker) |
| Examples → `/#examples` | unchanged (section owned by another worker) |
| Pricing → `/#pricing` | Fees → `/#pricing` (assumes the Pricing section becomes the doc's business model: 5% primary fee, 1% resale fee) |
| Contact Us, Privacy Policy, Terms of Use | unchanged |
| CTA "Get Template Free" → framer.link referral | Join the pilot → `/contact-us` |

The anchors are unchanged. If the other workers rename Use Cases, Examples or Pricing, the labels for those three need to follow.

## Hero (`YXKnmrrTt`)

| Template element | CUSP content |
| --- | --- |
| Badge "[ AI writing tool ]" | [ inference claims on Solana ] |
| H1 "Write better content. / Faster. With AI" | The forward market / for inference |
| Subtitle | Bonded providers presell inference capacity as claim tokens. Buyers redeem them for inference, and unused claims trade. |
| Button "Get Started" → /contact-us | Join the pilot → /contact-us |
| Button "Try Demo" → /contact-us | How claims work → /#features |
| Prompt placeholder "What do you want to write today?" | Pick a model, size and month |
| Mode tabs AI Writer / Brand Voice / Rewrite / Summarize | Buy / Redeem / Resell / Settle (the claim lifecycle verbs) |
| App mock "New chat" / "prompt" / LinkedIn prompt / "generating" | New block / Claim / "1,000M tokens of one open-weight model, one delivery month (illustrative)" / Redeeming (the doc's worked example, labelled illustrative) |

The app mock is a baked PNG (`Program (1) 1.png`). The desktop/tablet node `uPrggLWN7` and the phone node `dtjYinnla` both use it. I redrew only its four text labels with the copy above, in JetBrains Mono, keeping the template's tag colours and background texture. The new file is `cusp-claim-mock.png`, set on both nodes. The template's original visibility is kept: the hidden live copy `i6mEnTWsB` stays hidden, and it carries the same CUSP text. The alt text on both image nodes is now "CUSP claim mock: a block of 1,000M tokens of one open-weight model for one delivery month (illustrative)".

## Client Logos (`lHJmZ_eYw`) → "Built on"

CUSP has no customers to show, so this section now shows the Solana rails and standards CUSP builds on. It doesn't show any customers or partners.

| Template element | CUSP content |
| --- | --- |
| "Trusted by modern teams" | Built on Solana rails and standards |
| 5 fictional logos (DriveON, Courto, Vista, Rentigo, Carvia) in the ticker | Solana, USDC, SPL, x402, Anchor |

The new logos are grey wordmark SVGs in the template's style (#686868 rounded-square glyph plus Inter text converted to outlines). They are generic glyphs, not the official brand marks. All are 280×83 so the ticker spacing stays even.

Payment Channels was tried first but dropped: the label was too long for the ticker card. Anchor is in the doc's stack ("Anchor programs, LiteSVM tests and Codama clients").

## Problem And Difference (`Ek6zK8wJs`)

I added the scroll target `elementId: problem` so the footer can link to `/#problem`.

| Template element | CUSP content |
| --- | --- |
| Section header: "the difference" / "Where content friction ends, clarity begins" / subtitle | the problem / Inference has no forward market / Buyers cannot lock capacity or resell what they do not use. Providers cannot raise cash against future delivery. |
| ✕ card "Fragmented writing" + 3 bullets | v1 · Prediction market credit: Needed tokenized positions on Solana, in size / Jupiter’s onchain product did $6.01M in 30 days (DefiLlama) / Parked as collateral class two |
| ✕ card "Manual workflows" + 3 bullets | v2 · Neocloud contract credit: Needed lenders and enforcement on hardware / A category for teams with balance sheets / Dropped for now |
| ✓ card "AI-powered content flow" + 3 bullets | v3 · A forward market for inference: Needs no lender and no balance sheet / The buyer’s prepayment is the provider’s working capital / Sits where users already transact |

## Features (`lLy4rffpl`, anchor `#features`)

| Template element | CUSP content |
| --- | --- |
| Section header: "features" / "Everything you need to create better content" / subtitle | the claim / One claim, from bond to settlement / A prepaid, transferable right to a block of inference: a named model, a token quantity, a delivery month and a minimum throughput. |
| Smart Rewrite card | Bonded providers: Providers register an endpoint and lock a USDC bond until the delivery window settles. / The bond pays buyers if delivery is missed. |
| AI Writing card | Sealed auction: Each block sells in a sealed uniform-price auction. Buyers pay USDC into escrow. / The discount to spot is discovered, not assumed. |
| Tone Control card | Redeem per call: Agents spend claims through a payment channel. Delivery receipts release escrow. / Signed vouchers, claimed onchain in batches. |
| Ready Templates card | Resell or refund: Unused claims resell until the window closes. Misses are refunded, plus a bond penalty. / Non-delivery costs more than delivery. |

The card icons and accent colours are the template's own and are unchanged.

## Final CTA component (`Nl0qDHEcm`, 3 variants)

| Template element | CUSP content |
| --- | --- |
| "[ ready to start? ]" | [ devnet first ] |
| "Start creating better content today" | Help test the first / claim lifecycle |
| Subtitle | The devnet demo bonds a provider, auctions a block, redeems through an agent, / resells the rest, then misses a delivery and slashes the bond. |
| Get Started → /contact-us | Join the pilot → /contact-us |
| Try Demo → /contact-us | How claims work → /#features |

## Footer component (`mTSIMX7pF`, 3 variants)

| Template element | CUSP content |
| --- | --- |
| Logo "Verseo" | CUSP |
| Description | CUSP is a forward market for inference on Solana. Bonded providers presell capacity as claim tokens, and buyers redeem them or resell what they do not use. |
| Decorative "content_request" log | claim_lifecycle: / > 1,000M tokens, one delivery month / settling… / → provider bonded / → sealed auction cleared / → claims redeemed per receipt / output: / + escrow released on delivery / + unused claims resold / + misses refunded, bond pays penalty / status: window settled ✓ |
| "[ Contact us through e-mail ]" / verseo@gmail.com (mailto) | [ Contact ] / Contact page → /contact-us. The doc gives no CUSP email, so I didn't invent one. |
| Newsletter "Stay connected" + form | unchanged |
| [ navigation ] Product / Use Cases / Examples / Pricing | Mechanism / Use Cases / Examples / Fees (same anchors as the nav) |
| [ social ] X / Instagram / LinkedIn → the template author's and generic accounts | [ start here ] The problem → /#problem, The claim → /#features, Join the pilot → /contact-us. The doc lists no CUSP social accounts, so the column now links to sections on this page. |
| © 2026 Verseo | © 2026 CUSP |
| Built in Framer badge, "Created by Tvorba" | kept: accurate credit for the template design |

## Site metadata

The same title and description are set on the root (site default) and on the Home page:

- Title: CUSP — The forward market for inference on Solana
- Description: Bonded providers presell inference capacity as claim tokens. Buyers redeem them for inference, and unused claims trade. First release: one claim lifecycle on Solana devnet.
- Favicons: kept. They are the template's star glyph, with no text in them.

## Social image

The template's social image was a Verseo-branded hero render. It is replaced on both the site default and the Home page with a 1200×993 render of the new CUSP desktop hero.

## Verification

Screenshots were reviewed for every section above at desktop and phone, plus tablet for the Hero, Final CTA and Footer, and the phone Navigation menu (open). None shows overflow, clipped text or a layout break.

The phone hero title wraps to three lines ("The forward / market / for inference"). It reads cleanly and nothing is clipped.

## Linter warnings left as they are

All of these come from the template's own structure, and changing them would change its layout:

- Hero and How It Works lack a maxWidth; How It Works belongs to another worker.
- The Final CTA and Footer variants have no opaque fill. They are transparent by design so the page background shows through.
- The Footer stacks use negative spacing, which draws the overlapping grid-line panels.
- "Text sits at the bottom edge of a clipping layer" is flagged on the hero badge (`HdL4sFIsZ` in `tGl26PgvU`) and on the prompt placeholder (`Y6ymQXOq3` in `TKvBDbKkm`). Both parents are hug-height stacks with overflow clip, the template's text-reveal structure, and both new strings have no descenders. The screenshots show no clipping.

## Elements with no honest mapping

- **Client logos.** The template had customer logos; CUSP has no customers, so the section shows the rails it is built on.
- **Footer email.** The doc gives no CUSP email address, so the footer links to the contact page instead.
- **Footer social column.** The doc lists no CUSP social accounts, so the column links to on-page sections.
- **Payment Channels.** It is a real rail but too long for a logo card, so Anchor (also in the doc's stack) took that slot.

Nothing was deleted.
