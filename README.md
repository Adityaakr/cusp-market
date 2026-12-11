# CUSP site

The marketing site for CUSP, the forward market for inference on Solana.
It is a code rebuild of the Verseo Framer template (Next.js App Router, TypeScript, and Framer Motion through the `motion` package). The Framer projects are a design reference only; nothing here is exported from Framer.

## Run it locally

Requires Node.js 20 or newer.

```bash
npm install
npm run dev
```

Then open http://localhost:3000.

Other scripts:

```bash
npm run build      # production build (also type-checks)
npm run start      # serve the production build
npm run typecheck  # tsc --noEmit
```

## Where things are

- `app/`: root layout (fonts, navigation, footer), home page, `tokens.css` and `globals.css`
- `components/ui/`: shared primitives (Button, SectionHeader, Badge, Card, Section, icons, Appear)
- `components/layout/`: Navigation (with the mobile drawer), Footer, logo
- `components/sections/`: one file per home-page section; `Hero.tsx` is built, the rest are placeholders
- `lib/`: site copy and navigation (`site.ts`), breakpoints and motion presets (`tokens.ts`)
- `public/template/`: assets downloaded from the template, with sources in `SOURCES.md`

See `docs/design-system.md` for the tokens, the primitives, and how to add a section.
