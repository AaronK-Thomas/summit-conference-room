# Summit booking site

The public website for the **Summit by Rise Concepts** executive conference room. Outside guests see the room, its
prices and how booking works, and (from Phase 2) book and pay online.

The plan, with every open question and decision, is in the Summit repo:
`plans/aaron/websites/summit-conf-room-booking-website.md`. This is Phase 1: the site itself, with every unknown
marked as a placeholder.

## Working on it

Node 22.22 or later.

```sh
npm install
npm run dev -- --port 4400   # http://localhost:4400 (4321 is the Numbers POS site's)
```

All words on the site are in `src/content/site.ts`. Pages and components only arrange them.

### Address lookup (Google Maps key)

The Pay form's "Find your billing address" lookup needs the Google Maps browser key from the
`summit4312-site` Cloud project (summit@riseconcepts.com). Locally, put it in a `.env` file (ignored by git):

```sh
PUBLIC_GOOGLE_MAPS_API_KEY=AIza...
```

For the live site, add it as a repository **variable** named `PUBLIC_GOOGLE_MAPS_API_KEY` (Settings → Secrets and
variables → Actions → Variables). Google accepts the key only from `https://summit4312.com/*` and
`http://localhost:4321/*`, so test the lookup locally with `npm run dev -- --port 4321`, or add your dev port to the
key's website restrictions. Without a key the lookup is simply left out.

## The checks

Run each one on its own and read its result.

| command | what it proves |
|---|---|
| `npm run check` | types and templates compile |
| `npm run test:unit` | the launch gate fails on a broken site; prices are whole cents; the content rules hold |
| `npm run build && npm run check:links` | every internal link, image and `#anchor` resolves |
| `npm run test:e2e` | every page at phone and desktop sizes: axe (WCAG 2.2 AA), no sideways overflow, the menu, the day plan, the booking page, search basics |
| `npm run build && npm run check:placeholders` | **the launch gate.** Fails until nothing is left to fill in |

The launch gate is meant to fail until launch. It lists every `tbd(...)` still on the site, and it also fails while:

- there is no working phone or email link;
- online booking isn't connected (`site.bookingUrl` is empty, so the booking page carries `data-booking-pending`);
- search and sharing aren't ready (`site` in `astro.config.mjs`, `launched: true` in `site.ts`).

## Brand

From the Summit brand guide (November 2026).

- **Colors:** Summit Navy `#0E3A5A`, Rise Blue `#46708C`, Sky Blue `#DCE8EF`, Sage `#A8B8A1`, Pine `#2F5142`, White.
  Contrast for each pairing is noted at the top of `src/styles/global.css`.
- **Type:** Julius Sans One for big headlines, Barlow Condensed for labels and buttons, Barlow for body text. All are
  self-hosted from `@fontsource`, with size-matched Arial fallbacks so nothing moves while fonts load
  (`scripts/measure-fonts.mjs`).
- **Logos:** the supplied PNGs, trimmed by `scripts/crop-logos.mjs` into `src/assets/brand/`. The supplied `.svg`
  files only wrap the same PNGs. Astro serves the logos as WebP.
- **Icons and share image:** `npm run images` remakes them from the logos.
- **Motion:** all in `src/styles/motion.css`. Calm and brief: the top of each page settles in, the ridgeline rises,
  sections arrive as they scroll into view (`data-reveal`, or `data-reveal="stagger"` for a group), the day plan's
  bars draw across. Only transform and opacity move, nothing loops, and with reduced motion or without JavaScript
  the page is simply there. The browser tests run with reduced motion; the `motion` tests turn it on and check
  that everything ends fully shown and passes axe.

## Publishing

The site is hosted on GitHub Pages at https://summit4312.com. **Every push to `main` publishes it:**
`.github/workflows/pages.yml` runs the type check, the unit tests, the build and the link check, and only
publishes if all of them pass. Watch a run under the repo's Actions tab. A failed run leaves the live site as it was.

## What's left before launch

Rise supplies the prices, block times, photos, room details, address, phone, email, rental terms, cancellation
policy and privacy policy. Phases 2 and 3 build booking and payment.
