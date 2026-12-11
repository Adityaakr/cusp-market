# Fidelity log: CUSP site against the Verseo Framer template

Reference: the Verseo template (`verseo.framer.website`, Framer project `uLN7GjiGrGQYOwtSEZCZ`)
for design, and the CUSP Framer project (`A5Ly7UHgdBwJYktHJ2Xg`) for copy. Both were read
only; nothing was written to either Framer project.

Method: each section was compared at desktop (1200), tablet (810) and phone (390), with
template and local screenshots side by side and with box trees (position, size, padding,
gap, overlay borders) from the live pages. Screenshots and scripts are kept outside the
repo.

## Section heights after the pass (px)

| Section | 1200 template / local | 810 template / local | 390 template / local |
| --- | --- | --- | --- |
| Hero | 993 / 993 | 993 / 993 | 1081 / 1081 |
| Client Logos | 168 / 168 | 168 / 168 | 167 / 167 |
| Problem | 781 / 781 | n/a / 1214 | 1095 / 1096 |
| Features | 781 / 781 | 1340 / 1366 | 1430 / 1415 |
| Use Cases | 962 / 962 | 949 / 949 | 954 / 967 |
| How It Works | 2970 / 2970 | 2970 / 2970 | 1280 / 1294 |
| Results | 967 / 967 | 1262 / 1262 | 1524 / 1521 |
| Examples | 1624 / 1624 | 1609 / 1611 | 1903 / 1833 |
| Integrations | 183 / 183 | 183 / 183 | 182 / 182 |
| Testimonials | 759 / 759 | 746 / 758 | 1215 / 1177 |
| Pricing | 1076 / 1076 | 1062 / 1098 | 1851 / 1836 |
| FAQ | 854 / 837 | 890 / 849 | 1056 / 1005 |

The open-marketplace section has no counterpart in the template (see below). Gaps that remain at tablet and phone come from copy length: CUSP's
descriptions, list items and answers wrap to a different number of lines than Verseo's.

## Site-wide

- **Borders.** Framer draws borders as `::after` overlays that take no layout space. The local
  site had real borders, so every box was 1 to 3px off and drifted further down the page.
  - Changed: section edge lines, cards, cells, toggles, toolbars and tabs now use overlays or
    inset box-shadows of the template's width (1px, 1.5px or 2px). Sides follow the template
    cell by cell (for example 0/2/2/2 on the Results rows).
- **Corner brackets.** The template puts a 10x10.5 bracket in every cell corner. Local counts
  now match at 1200: Features 16, Use Cases 24, How It Works 56 (local 57), Results 20,
  Examples 108, Testimonials 12, Pricing 24, FAQ 48.
- **Section padding.** Phone sections use 100px top, 50px bottom and 24px sides
  (`--section-pad-*` tokens), and the header-to-body gap drops from 60px to 40px.
- **Button.** The text roll uses 18px lines, matching the template.
- **Font.** The product owner asked for Satoshi in place of Inter and Space Grotesk.
  - Satoshi is self-hosted from `public/fonts/` with `next/font/local` under the ITF Free Font
    License from Fontshare, which allows self-hosting on our own site. JetBrains Mono stays
    for mono labels.
  - Section heights did not move at any width after the swap. Line breaks differ slightly
    from the template's Inter.
- **Structure the local site invented** (extra wrappers, borders, gaps and labels) was
  removed section by section in the desktop pass (commit `2fca01b`).

## Sections

### Navigation
- Desktop, tablet and the phone drawer match the template. The drawer links and button
  were checked open at 390.
- The CTA reads "Get started" (it was "Join the pilot"; see Copy).

### Hero
- **Tablet.** Rebuilt on the template's 7-column grid: 8 horizontal lines 86px apart from
  y=62, and vertical lines over the first six rows. The hero has 180px top padding, the
  text block 80% width with 0 30px 44px padding, and the chat card is 573px wide,
  overlapping the dashboard by 11px. Hero height is 993, as in the template.
- **Phone.** 120px top and 24px left padding, a 346px text column, and the "Chat mobile"
  panel with 42px bottom padding. The dashboard is 1098x367 from x=24 with the
  scroll-linked tilt. Hero height is 1081, as in the template. Overflow is clipped sideways
  only, so the clouds still run into the next section.
- **Dashboard mockup (product owner's request).** The grey skeleton is replaced with the CUSP app
  as an agent sees it.
  - The input card types out "Buy 500M Llama 3.3 70B tokens for January".
  - The window, laid out like the CUSP app (Market, Resale, Portfolio, Gateway,
    Score; claim symbols like `cL70-JAN27-1`), shows:
    - the sealed bid;
    - the auction clearing at $0.30 against $0.40 spot (the product doc's worked example);
    - the claim token minted;
    - redemption through the gateway, with a signed receipt marked "model verified";
    - the provider's CUSP Score.
  - The sidebar marks the figures "illustrative".
  - The template's layout, glass card, scale and spring motion are unchanged. The caret
    and typing respect reduced motion.

### Client Logos
- **Ticker.** The template's ticker geometry is kept: 45px tall, 25% edge fade and 20px per
  second.
- **Logos (product owner's request).** The CUSP Framer project's generic glyphs for Solana, USDC,
  SPL, x402 and Anchor are replaced with official logo files.
  - Inference providers serving open-weight models: Together AI, Fireworks AI, DeepInfra,
    Hyperbolic, io.net, Akash and Nous Research.
  - The Solana stack: Solana, USDC, Phantom, Jupiter and Pyth.
  - The label reads "Works with the providers and rails builders already use".
  - All logos are drawn in one grey, like the template's wordmarks.
  - Sources and the small changes made to the files are listed in `public/logos/SOURCES.md`.
  - None of these organisations is presented as a partner.
- **Layout.** Logos now vary in width, so each one carries its gap on the right and the
  track slides by half its width.

### Problem
- Cell overlays are 0/2/2/0 on tablet and phone.
- On phone the title-to-list gap is 16px and the icon tile is 28px.
- Not closed: the phone height is within 1px. The tablet description is CUSP copy and runs
  longer than the template's.

### Features, Use Cases
- These already matched at 1200 after the desktop pass.
- Tablet and phone follow the template's 42px and 32px gaps.
- Not closed: Use Cases on phone is about 13px taller, because the CUSP answers are longer.

### How It Works
- **Tablet.**
  - Card column 33%, with cells sized to their content.
  - Steps grid: 10% side columns, side panels 74 / fill / 212.
  - Centre panels: 86px top, 68px bottom.
- The marker counts match the template.

### Results
- **Rebuilt to the template's overlay borders.**
  - Rows and cards: 1px on the cards; 0/2/2/2 on the top row, stats and bond.
  - Stat cells are 240px, and each stat body has a 2px top rule.
  - The toolbar is 130x32 with a 2px overlay.
- **Tablet and phone.** 42px gaps on tablet; 32px gaps and a 22px text-to-button gap on phone.
- **Kept on purpose.** The counters stay black: the template draws them white, but the CUSP
  worked example has to stay readable. The number ticker uses coded tiles that carry the
  same figures as the CUSP Framer PNG tiles.

### Examples
- Tablet: the text cell is 33% wide, with 10% side columns.
- Phone: the text cell has a 16px gap.
- **Kept on purpose.** The mockups stay coded (Score, Curve and lifecycle cards) rather than
  the CUSP Framer PNGs, so they stay sharp and editable.
- **Not closed.** The phone height is 70px shorter, because CUSP's card copy is shorter.

### Integrations
- Matches the template at every width (wordmark ticker).

### Open Marketplace (the one intentional addition)
- Built from two native template patterns, so it reads as part of the page:
  - one Examples card for the gateway, with a mockup;
  - a Features-style grid for the other add-ons, as "With Icon" value cards with brackets.
- Every add-on is labelled Planned or Roadmap. None is presented as live.

### Testimonials ("Who is asking")
- The frame is a 1.5px overlay, and the raised card's shadow starts with a 1px inset border.
- **Product owner's request.** The MC, SF and GR monograms are replaced with the official marks of
  Multicoin Capital, the Solana Foundation and Galaxy, set in a white 40px tile. The cards
  still say the asks are paraphrased from published work, and that none of these
  organisations is a customer or endorser.
- Desktop line breaks are hidden below 1200, as in the template.

### Pricing
- **Desktop.** The toggle and card borders are overlays. The badge has its own brackets.
  Bullets are centred with a 2px top rule, and the block stack is 24px apart.
- **Phone.** Cards stack edge to edge with no gap, as in the template.
- **Not copied.** On tablet, the template's cards are a fixed 466px that their content
  overflows. That is a bug in the template, so local cards grow with their content (+36px).

### FAQ
- Matches at 1200 apart from answer length (local is 17px shorter).

### Final CTA
- The template's CTA component (`Nl0qDHEcm`), on the home page and at the end of every
  inner page.
- Heights: 517 against 518 locally at 1200 and 810. On phone the local section is 559
  against 605, because the CUSP heading and text wrap to fewer lines.

### Footer
- **Desktop.** Rows are 182 / 205 / 63, and the brand logo is 44px tall.
- **Tablet and phone.** 11px content padding and 6px gaps between rows. The brand panel is
  50% wide and the terminal is hidden. The newsletter is centred with a 415px form, and the
  link columns are centred.
- **Not copied.** The footer has no "Built in Framer" badge, and its credit line is honest.
- **Not closed.** The brand text runs to 4 lines, against 3 in the template.

### Inner pages
- **Contact, Privacy and Terms on tablet.**
  - The text block starts 120px down (180px on Contact) and stays at a fixed height, so the
    card starts at y=300 (y=408 on Contact), as in the template.
  - The card spans the page between the 11px edge lines.
- **Phone.** The card is 368px wide with 16px padding.
- **Legal text.** Restyled to the template at every width: 48px padding, body 16px / 1.3em
  in rgb(51,54,55), headings 26px / 1.4em Medium.
- **Heights.**

  | Page | 1200 template / local | 390 template / local |
  | --- | --- | --- |
  | Contact | 2915 / 3008 | 4151 / 4155 |
  | Privacy | 3233 / 3252 | 5211 / 5069 |

  The local legal text is the CUSP placeholder copy, not Verseo's.
- **404 on phone.** 100px top padding, a 160px "404" at 1.1em and 40px gaps. The h1 sits at
  y=129, as in the template.
- **Kept on purpose.** The legal pages still say they are placeholders pending review by
  counsel. Presenting them as final terms would not be honest.

## Copy (product owner's request: mainnet positioning)

- Removed every "devnet", "pilot", "30-day" and "v1/v2/v3" label from the site. The
  Problem cards keep their titles without version numbers.
- Rewrote these pieces to present CUSP as a mainnet product:
  - the final CTA ("on solana mainnet");
  - the Examples lifecycle card;
  - the FAQ "Is CUSP on mainnet?";
  - the contact page;
  - the contact card status ("Solana mainnet");
  - every "Join the pilot" button, now "Get started".
- No volumes, users or TVL were added. Add-ons the product doc does not describe as built
  stay "Planned" or "Roadmap".
- Kept on purpose: `/v1/chat/completions` in the gateway mockup. It is the
  OpenAI-compatible API path, not a CUSP version label.
