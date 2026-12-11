# CUSP site: front sections (Nav, Hero, Logos, Problem, Features, Final CTA, Footer, metadata)

Framer project: the CUSP project (edited on `main`; branching is unavailable on this plan).
Source of every claim: the CUSP product doc.

Status: **paused** while the Framer changes are reviewed. Everything below is already written to the project; the open items at the end are not.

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
| Prompt placeholder "What do you want to write today?" | Which model, how many tokens, which delivery month? |
| Mode tabs AI Writer / Brand Voice / Rewrite / Summarize | Buy / Redeem / Resell / Settle (the claim lifecycle verbs) |
| App mock "New chat" / "prompt" / LinkedIn prompt / "generating" | New block / Claim / "1,000M tokens of one open-weight model, one delivery month (illustrative)" / Redeeming (the doc's worked example, labelled illustrative) |

The desktop app mock was a baked PNG (`uPrggLWN7`) with Verseo text in it. Next to it, the template had a hidden live copy of the same mock (`i6mEnTWsB`). I hid the PNG and showed the live copy, which carries the CUSP text above. Both are the same size and sit inside the same animated parent, so the motion is unchanged.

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

## Open items, not done because of the pause

1. **Phone hero app mock.** The phone breakpoint shows a separate baked PNG (`dtjYinnla`, the template's `Program (1) 1.png`) that still reads "New chat / prompt / Write a LinkedIn post… / generating". It also has the alt text "Verseo AI content dashboard shown on a mobile device". Plan: redraw only the four text labels in that PNG with the CUSP copy, upload it, and set it as this node's fill. Then change the alt text to describe the CUSP claim mock.
2. **Social image.** The site and Home social image (`6 (2).png`) is a Verseo-branded hero render. It needs a CUSP render of the new hero.
3. **Phone prompt placeholder.** "Which model, how many tokens, which delivery month?" overflows its field on the phone breakpoint. Plan: shorten it to about 28 characters (for example "Pick a model, size and month") in all three breakpoints.
4. **Phone hero title.** It wraps to three lines ("The forward / market / for inference"). It is readable, with no clipping.
5. **Linter warnings.** These warnings come from the template's structure and were not changed: Hero and How It Works lack a maxWidth; the Final CTA and Footer variants have no opaque fill; the Footer stacks use negative spacing, which is part of its grid-line design. The hero badge `HdL4sFIsZ` is flagged as sitting at the bottom edge of its clipping parent `tGl26PgvU`. The badge text has no descenders, but the warning still needs a check before done.
6. **Final screenshot pass.** Desktop and phone screenshots still need to be taken for every section above once the remaining edits land. Desktop Hero, Logos, Problem, Features, Nav, Final CTA and Footer, and phone Problem, Features, Final CTA, Footer and the open Nav, have been reviewed and show no clipping.
