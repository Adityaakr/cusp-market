# CUSP site: Testimonials, Pricing, FAQ and inner pages

Framer project: the CUSP project

Branching is not included in this Framer project's plan (`createBranch` fails
with "Branching is not included in this project's plan"), so these edits are on the project's `main`. Main is an unpublished
duplicate of the template. Nothing was published or deployed.

Status: every change listed below is already written to Framer `main`.
Framer writes then stopped, pending review. No further Framer edits were made
after that.

Source of every claim: the CUSP product doc ("CUSP: the forward market for
inference on Solana"). Layout, components, spacing, typography and all motion
(appear effects, variant toggles, hover states) are unchanged. Only copy,
control values and three avatar images were changed.

## Home `/`: Testimonials, now "Who is asking"

| Template element | CUSP copy |
| --- | --- |
| Eyebrow `testimonials` | who is asking |
| Heading | Three published asks / for this instrument |
| Description | A venture fund, a research desk and the Solana Foundation have each asked for it in writing. Paraphrased from their published work. None of them is a CUSP customer or endorser. |
| Card 1: rating `4,9` | Oct 8, 2026 |
| Card 1: quote | Asked for transferable capacity receipts and forwards that start with physical delivery, plus a verification layer. |
| Card 1: name / role | Multicoin Capital / Shayon Sengupta, published thesis |
| Card 2 (featured): rating | Nov 9, 2026 |
| Card 2: quote | Listed an open marketplace for AI inference, with provider reputation and proof of which model served a request. (Tablet: "Listed an open AI inference marketplace with payment channels, provider reputation and model proofs." so it fits the card.) |
| Card 2: name / role | Solana Foundation / Jacob Creech, Request for Startups |
| Card 3: rating | Jul 13, 2026 |
| Card 3: quote | Asked for an instrument that pairs a fixed term and compute denomination with transferability. |
| Card 3: name / role | Galaxy Research / Lucas Tcheyan, published research |
| Avatar photos (stock people) | Replaced with plain dark monogram tiles: MC, SF, GR (initials, not logos) |

Not mapped / kept as is:
- The star glyph next to the rating number is inside the shared Testimonial
  Card component. I left it as decoration next to the date rather than edit
  the component.
- The quote-mark glyph stays. The card text is written as a third-person
  paraphrase ("Asked for…", "Listed…") with no quotation marks, so it does not
  read as a quote.

## Home `/`: Pricing, now "Business model" (anchor `#pricing` kept)

| Template element | CUSP copy |
| --- | --- |
| Eyebrow `pricing` | business model |
| Heading | A fee on each sale / and each resale |
| Description | CUSP holds no inventory and no loan book, so there is no balance sheet to fund. Providers pay on primary sales, sellers pay on resales. |
| Toggle Monthly / Annual | Rates / Example |
| Badge "Popular" | Core fee |
| Card button "Get Started" (→ /contact-us) | Join the pilot (link unchanged) |

Rates view:

| Card | Title | Subtitle | Price | Bullets |
| --- | --- | --- | --- | --- |
| Left | Resale | Paid by the seller, on resale value | 1% | Charged on each claim resale; Unused claims trade on an order book; Open until the delivery window closes; Buyers keep an exit for unused tokens |
| Middle (featured) | Primary sale | Paid by the provider, on sale proceeds | 5% | Charged on each block sold at auction; One clearing price per sealed auction; No inventory and no loan book; SF Compute takes about 10% (eWeek) |
| Right | Data feeds | Later, for routers, lenders and venues | Later | Score: each provider’s delivery record; Curve: prices by model and month; Built from real prepaid trades; Not priced yet |

Example view (the doc's worked example, labelled illustrative):

| Card | Subtitle | Price | Bullets |
| --- | --- | --- | --- |
| Resale | 1% of a $49.50 resale, illustrative | $0.495 | Buyer A resells 150M unused tokens; At $0.33 per 1M tokens; Seller receives $49.005; Illustrative values, not quotes |
| Primary sale | 5% of a $300 block sale, illustrative | $15 | 1,000M tokens, one delivery month; Clears at $0.30 per 1M, 25% below spot; Provider nets $285 on full delivery; Illustrative values, not quotes |
| Data feeds | Later, for routers, lenders and venues | Later | Score: share delivered and uptime; Score: latency and spot checks; Curve: clearing and resale prices; Not priced yet |

The tablet variants use shorter subtitles and bullets with the same facts
(for example "Paid by the seller", "On each claim resale", "SF Compute takes
~10%"), because the template's tablet cards are narrow and the longer lines
overflowed. No subscription tiers or dollar plans remain.

## Home `/`: FAQ

| Template element | CUSP copy |
| --- | --- |
| Heading | How a claim settles, / and what is unproven |
| Description | The mechanism, the risks and the open questions, before anything reaches mainnet. |
| Q1 | What is a CUSP claim? A prepaid, transferable right to a block of inference: a named model, a token quantity, a delivery month and a minimum throughput. Each block is one SPL token series on Solana. |
| Q2 | Is there leverage or margin? No. Every claim is fully prepaid and physically settled, so there is no leverage, no margin calls and no price oracle in the settlement path. |
| Q3 | What if a provider misses delivery? At window end, undelivered claims are refunded from escrow at the clearing price, and the provider’s USDC bond pays a penalty on top. The miss is recorded in the provider’s public CUSP Score. |
| Q4 | How do buyers know which model served? Random spot checks against reference outputs, plus hardware attestation where a provider offers it. Output tests alone are unreliable, so the slashable bond carries the weight. |
| Q5 | Is CUSP live? Not yet. The first build is one devnet lifecycle: a provider bonds and sells a block, a buyer redeems, a claim resells, and a missed delivery is slashed. A 30-day pilot then tests whether ten buyers will prepay. |
| Q6 | What are the open risks? The largest is behavioural: buyers may not prepay or redeem. Legal treatment of transferable prepaid claims is also open, so counsel reviews the structure before any mainnet sale. Nothing here is legal advice. |

## `/contact-us`

| Template element | CUSP copy |
| --- | --- |
| Hero description | Providers with idle capacity and buyers with inference bills: tell us what you run or spend, and we’ll follow up about the devnet pilot. |
| Form card heading | Tell us which side you’re on |
| Form card body | Providers: how much capacity sits idle, and at what price would you presell it? Buyers: what do you spend on open-weight inference each month? |
| `[ contact us through e-mail ]` / `verseo@gmail.com` | `[ pilot status ]` / Devnet first. The doc gives no CUSP email address, so I did not invent one. |
| Subject placeholder | Provider or buyer? |
| Message placeholder | Your model, monthly inference spend or idle capacity… |
| Testimonials block | Same "Who is asking" copy and cards as the home page (shorter card text on tablet) |
| Page title / description | Contact CUSP / Providers and buyers: talk to CUSP about the devnet pilot for prepaid, bonded inference claims on Solana. |

Not mapped: the Full Name and Email placeholders ("Jane Smith",
"jane@framer.com") are unchanged template placeholders. The form has no
submission destination configured (unchanged from the template).

## `/privacy-policy` and `/terms-of-service`

The body text lives in the "Privacy Policy" and "Terms of Service" CMS
collections.

- Subtitle "Last updated: June 2026" → "Placeholder, pending counsel review"
  (all breakpoints).
- First paragraph → "Placeholder text pending review by counsel. This is not
  CUSP’s final privacy policy / These are not CUSP’s final terms, and nothing
  on this site is legal advice."
- "[Your Website Name]" → CUSP; "[yourwebsite.com]" → "[CUSP website address]".
- Page titles: "Privacy Policy — CUSP", "Terms of Service — CUSP", with
  placeholder descriptions.
- No new legal terms were written. The remaining template text is untouched,
  including placeholders such as "[your email address]" and
  "[Your Jurisdiction]", and the template's "brand design services" section in
  the terms. Counsel needs to replace all of it before launch.

## `/404`

| Template element | CUSP copy |
| --- | --- |
| Body | This page doesn’t exist. / Head back to the homepage to see how CUSP claims work. |
| Page title / description | Page Not Found — CUSP / The page you’re looking for could not be found. Return to the CUSP homepage. |

## Diagnostics

The linter reports three layout warnings outside my text edits, all from the
original template:
- maxWidth warnings on the home Hero and How It Works sections, which belong
  to other workers.
- On the Contact page Hero, a missing maxWidth and a "siblings too close"
  warning on the decorative Results Surface.

I left them as they are to keep the template's layout exactly. My edits added
no new diagnostics. I checked screenshots of every section and page above at
desktop, tablet and phone, and fixed the overflow I found (tablet testimonial
cards, tablet pricing bullets, toggle label width).
