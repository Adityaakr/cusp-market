# CUSP design system

This site rebuilds the Verseo Framer template in code. The values below were read from the template project (`uLN7GjiGrGQYOwtSEZCZ`) without changing it. CUSP copy and the CUSP logo come from the CUSP Framer project (`A5Ly7UHgdBwJYktHJ2Xg`) and the CUSP product doc.

Content rule for every section: use copy from the product doc only. Do not invent claims, customers, metrics, logos, quotes or testimonials. If the template has a slot the doc can't fill (customer logos, testimonials), leave it out or ask, rather than fake it.

## Tokens

### Where they live

| What | File |
| --- | --- |
| Colours, type sizes, radii, shadows, spacing (CSS custom properties) | `app/tokens.css` |
| Text style classes (`.t-h1`, `.t-body-18`, …) and base element styles | `app/globals.css` |
| Breakpoints, media queries, motion presets (TypeScript) | `lib/tokens.ts` |
| Site copy, nav links, section anchor ids | `lib/site.ts` |

### Breakpoints

| Name | Range | Notes |
| --- | --- | --- |
| Desktop | ≥ 1200px | The template's base layout |
| Tablet | 810px to 1199.98px | `@media (max-width: 1199.98px)` |
| Phone | ≤ 809.98px | `@media (max-width: 809.98px)` |

CSS variables can't be used inside `@media`, so write these numbers literally in CSS modules. In TypeScript, use `media.*` from `lib/tokens.ts`.

### Colour

| Token | Value | Use |
| --- | --- | --- |
| `--color-black` | rgb(24,24,24) | Text, primary button, dark surfaces |
| `--color-black-hover` | rgb(51,54,55) | Primary button and link hover |
| `--color-white` | #fff | Cards, inputs, secondary button |
| `--color-main-grey` | rgb(249,249,249) | Page background, nav |
| `--color-bg-alt` | rgb(246,246,246) | Tab groups, quiet fills |
| `--color-border` | rgb(237,237,237) | Borders, grid and edge lines |
| `--color-border-strong` | rgb(195,196,196) | Stronger dividers |
| `--color-text-secondary` | rgb(104,104,104) | Eyebrows, labels, secondary text |
| `--color-text-muted` | rgb(133,133,133) | Placeholders, inactive tabs |
| `--color-violet` / `-red` / `-yellow` / `-green` / `-blue` | template accents | Tags and tab icons only |
| `--color-white-50`, `--color-white-90`, `--color-grey-30` | translucent fills | Glass surfaces, footer panel borders |
| `--color-sky-1`, `--color-sky-2` | rgb(218,227,237), rgb(183,202,224) | Footer gradient |

### Typography

Fonts load through `next/font` in `app/layout.tsx`: Satoshi (`--font-sans` and `--font-display`, everything including the wordmark), self-hosted from `public/fonts/` with `next/font/local` under the ITF Free Font License from Fontshare, and JetBrains Mono (`--font-mono`, code-like UI labels) from `next/font/google`. The template uses Inter; CUSP swaps it for Satoshi, so text widths and line breaks differ slightly from the template.

| Class | Desktop / Tablet / Phone | Weight | Tracking | Line height |
| --- | --- | --- | --- | --- |
| `.t-h1` | 60 / 52 / 42px | 600 | −0.03em | 1.1em |
| `.t-h2` | 48 / 42 / 34px | 600 | −0.03em | 1.1em |
| `.t-h3` | 32px | 600 | −0.03em | 1.1em |
| `.t-body-18` | 18 / 18 / 16px | 400 | −0.02em | 1.4em |
| `.t-body-16` | 16 / 16 / 15px | 400 | −0.02em | 1.4em |
| `.t-body-15` | 15 / 15 / 14px (secondary colour) | 400 | −0.02em | 1.2em |
| `.t-body-14` | 14px | 400 | −0.01em | 1.4em |
| `.t-body-12` | 12px italic, secondary | 400 | 0 | 1.4em |
| `.t-link` | 15px | 400 | −0.01em | 20px |
| `.t-subtitle` | 14px, secondary (eyebrows) | 400 | −0.02em | 1.2em |
| `.t-title-20` / `-24` / `-28` | 20, 24, 28px (phone 18, 20, 24) | 500 | −0.01em | 1.2em |
| `.t-badge-12` | 12px | 500 | 0 | 14px |
| `.t-metric-label` | 14px uppercase | 300 | 0 | normal |
| `.t-footer-label` | 14px lowercase, secondary | 400 | 0 | 1.2em |

### Radii, shadows, spacing

- Radii: `--radius-xs` 4px (buttons, tabs), `--radius-sm` 5px (inputs, icon buttons), `--radius-md` 6px (footer panels), `--radius-lg` 12px (inner cards), `--radius-xl` 16px (glass shell).
- Shadows: `--shadow-card`, `--shadow-float` (glass card), `--shadow-dashboard` (`0 4px 50px` warm 6%). The template's layered shadows were only read approximately, so these are close matches rather than exact values.
- Spacing: sections use `--section-pad-y` (120px desktop and tablet, 80px phone) and `--gutter` (40px, 20px phone); sections are separated by a 1.5px `--color-border` top border; the nav inner width is capped at `--page-max` (1440px) and content at `--content-max` (1360px); the vertical edge lines sit `--edge-inset` (11px) in from the viewport sides.
- The phone section padding (80px) is an assumption; the template's phone value wasn't captured.

### Motion

Presets are in `lib/tokens.ts`:

- `springAppear`: spring 0.8s, bounce 0.1. This is the template's default appear effect, starting from opacity 0 with a y offset of 50, 40 or 20px. Stagger delays are 0, 0.1 and 0.2s.
- `springAppearBouncy`: bounce 0.2, used for the hero buttons.
- `springDrawer`: spring 0.4s, for the mobile drawer.
- `tweenLinkReveal`: ease [0.25,1,0.5,1] over 0.5s. Drawer links reveal line by line, 0.05s apart.
- `springScrollTransform`: stiffness 400, damping 100. The hero dashboard starts at rotateX 40deg, scale 0.8, y −80 and settles flat as it comes into view.
- Button hover uses a "text roll": the label slides up to reveal a second copy, in CSS (`Button.module.css`).

`MotionProvider` sets `reducedMotion="user"`, so motion components respect the visitor's setting. Scroll-scrubbed effects check `useReducedMotion()` themselves.

## Primitives (`components/ui/`)

| Component | Template source | Notes |
| --- | --- | --- |
| `Button` | Main Button `MKFq6tLwu` | `variant="primary" \| "secondary"`, `href` (renders `Link`, `<a>` for external links, `<button>` otherwise), `width={142}` or `"full"`. Text-roll hover. |
| `SectionHeader` | Section Header `qf2zp_wRz` | `eyebrow`, `title`, `description`, `level="h2" \| "h3"`, `align`. 768px wide; appears on scroll (eyebrow at 0s, heading and description at 0.1s). |
| `Eyebrow` | `[ label ]` subtitle | Brackets with a 6px gap. |
| `Badge` | Badge 12 / chat tabs | `variant="tab" \| "tag" \| "outline"`, `tone`, `active`, `icon`, `mono`. |
| `Card`, `CornerBrackets` | panels across the template | `variant="panel" \| "glass" \| "framed" \| "outline"`. |
| `Section` | section frames | Anchor `id`, `label`, the template padding and 1.5px top border, centred content column. `bare` drops the padding. |
| `Appear` | appear effects | `y`, `scale`, `delay`, `transition`, `onMount`. Plays once in view. |
| `Icons` | traced vectors | `PlusStarIcon`, `CircleStarIcon`, `CornerBracketIcon`, `SparkleIcon`, `WaveformIcon`, `DotGridIcon`, `HamburgerIcon`, `CloseIcon`. |
| `SectionPlaceholder` | — | Temporary dashed box used by unbuilt sections. |

Layout pieces (`components/layout/`):

- `Navigation`: fixed, Main Grey with a 2px blur. On tablet and phone it collapses to a hamburger and drawer.
- `Footer`: brand, contact, newsletter (UI only, no backend) and link panels over the sky gradient.
- `Logo`: `LogoMark` and `Wordmark`.
- `EdgeLines`: the 11px vertical lines.

## Section folder convention

`components/sections/` holds one file per home-page section. `app/page.tsx` renders them in the template's order:

| Order | File | Anchor id (`sectionIds`) | Template section |
| --- | --- | --- | --- |
| 1 | `Hero.tsx` (+ `hero/`) | `hero` | YXKnmrrTt (built) |
| 2 | `ClientLogos.tsx` | `client-logos` | lHJmZ_eYw |
| 3 | `ProblemAndDifference.tsx` | `problem` | Ek6zK8wJs |
| 4 | `Features.tsx` | `features` | lLy4rffpl |
| 5 | `UseCases.tsx` | `use-cases` | uJfWhNQQy |
| 6 | `HowItWorks.tsx` | `how-it-works` | dv5Lyiz0v |
| 7 | `Results.tsx` | `results` | eoxLm0WIX |
| 8 | `Examples.tsx` | `examples` | spxyNbBOB |
| 9 | `Integrations.tsx` | `integrations` | AIv8srfiR |
| 10 | `Testimonials.tsx` | `testimonials` | Q1tL44MK7 |
| 11 | `Pricing.tsx` | `pricing` | ZUoUQ3yvf |
| 12 | `Faq.tsx` | `faq` | FgN_P_asw |
| 13 | `FinalCta.tsx` | `final-cta` | Nl0qDHEcm (in the template's layout, above the footer) |

The nav and footer link to `#features` (Mechanism), `#use-cases`, `#examples`, `#pricing` (Fees) and `#problem`. Keep those ids.

## Adding or building a section

You own one section file, plus a folder for its parts if you need one. Leave the shared files alone.

1. Open `components/sections/<Name>.tsx`. Keep the export name and the `<Section id={sectionIds.<key>} label="…">` shell. Replace the `SectionPlaceholder` with your content.
2. Put sub-components and styles in `components/sections/<name>/`, for example `components/sections/pricing/PriceCard.tsx` and `Pricing.module.css`. Use CSS modules, not global CSS.
3. Build from the primitives: `SectionHeader` for the heading block, `Button`, `Badge`, `Card`, `Appear` for scroll-in motion, and the `.t-*` text classes. Use the CSS variables for colour, radius and spacing; don't hard-code new colours.
4. Read the matching template section in Framer (ids above) for layout and motion. Match it at desktop, tablet and phone.
5. Take copy from the CUSP product doc, following the content rule at the top of this page.
6. Need a template image? Download it into `public/template/<section>/` and add its source to `public/template/SOURCES.md`.
7. Check your work: `npm run build` passes, `npm run dev` renders it, and the anchor link from the nav or footer scrolls to it.

Shared files are `app/*`, `components/ui/*`, `components/layout/*`, `lib/*` and `app/page.tsx`. Change them only when you truly need to, and say so in your report, so parallel workers don't conflict. Adding a brand-new section means a new file here, a new key in `sectionIds` and a new line in `app/page.tsx`. That's a shared-file change, so coordinate it.
