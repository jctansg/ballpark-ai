# Ballpark AI

A daily game of sizing one thing against another. Everyone gets the same five
comparisons each day ("How many people, stacked head to toe, would reach the
top of the Burj Khalifa?"), with 20 seconds for each. Drag the bar up or down
(or use the arrow keys, or type a number) to say how many times bigger B is
than A; the view zooms out as it grows. Then the bar sweeps to the truth, your
guess stays as a dashed outline, and a strip shows how everyone else guessed.
A perfect guess scores 100, and every factor of ten off costs 50, so a day is
out of 500.

**Live:** https://jctansg.github.io/ballpark-ai/

Built with Astro (latest, static output), vanilla JavaScript and npm — no
React or other framework, no bun.

## Run locally

```sh
npm install
npm run dev       # http://localhost:4321/ballpark-ai/
npm run build     # static site -> dist/
npm run preview   # serve dist/ locally
npm test          # node --test (no bun needed)
```

`npm run dev` has no Worker, so it draws a labelled sample crowd instead of
real guesses (`sampleCrowd` in `src/lib/crowd.js`). The built site hides the
crowd when the Worker/DB cannot answer.

## AI-written questions (bring your own key)

Open **Connect your AI** (or **AI settings**) in the header, the status pill,
or the link at the bottom of the card. Enter any OpenAI-compatible
chat completions endpoint: a Base URL (`https://api.openai.com/v1`,
`https://openrouter.ai/api/v1`, `http://localhost:11434/v1`, …), an API key
(stored only in this browser's localStorage), and a model id. **List** fetches
the endpoint's `/models`; **Test connection** sends a tiny "ready" request.

- The daily set always comes from the built-in pool in `src/lib/pairs.js`.
- Each time the player presses **Play a new set** on the score screen (retry
  or continue beyond the initial set), the app asks the connected AI for five
  **fresh** comparisons in the page's language, excluding questions already
  played.
- Every model reply is parsed and validated in `src/lib/ai.js`: ratio between
  1.5 and 10,000, both sides named, no duplicate questions, safe `https` links
  only, unknown icon names fall back to a safe icon. Invalid questions are
  refused, the model is asked again (up to 3 attempts), and the local pool
  fills any gap.
- With no AI configured, each new set is a shuffled pick of unseen local
  comparisons (`freshDeck` in `src/lib/game.js`).

The key never goes to our servers; there is no backend for the AI calls.

## SEO and languages

- Astro renders every page with localized `<title>`, description, keywords,
  canonical, `hreflang` alternates, Open Graph, Twitter meta tags (with image
  alt) and PWA meta tags (`src/layouts/Base.astro`, `src/lib/seo.js`,
  `src/data/seo.js`).
- JSON-LD (`WebApplication` schema with author, sameAs and image) is embedded
  in the head; 404 pages are `noindex, follow` with no canonical or JSON-LD.
- `/sitemap.xml` (all 12 languages with hreflang alternates, daily change
  frequency) and `/robots.txt` are generated at build time
  (`src/lib/sitemap.js`).
- PWA: `public/manifest.webmanifest` provides standalone install icons
  (192/512 PNG, maskable and SVG), the Apple touch icon and app meta tags.
  `public/sw.js` is registered only in production (`src/layouts/Base.astro`),
  caches the core shell and icons, serves network-first with an offline
  fallback, and skips `/api/*`, dev modules and cross-origin requests. Dev
  clears any old registration and cache.
- Twelve languages: English at `/`, others at `/zh/`, `/es/`, `/fr/`, `/id/`,
  `/pt/`, `/ru/`, `/ar/`, `/ja/`, `/ko/`, `/vi/`, `/hi/`. The header language
  selector switches pages. UI strings live in `src/lib/i18n.js`, and the
  built-in comparisons are translated in `src/data/pairs/<lang>.json`
  (`src/lib/pairs-i18n.js` embeds only the current page's locale as
  `#pairOverrides`, which `src/lib/pairs-localize.js` merges over the English
  pool). AI prompts stay English but ask the model to write questions in the
  page's language.
- Saved progress is shared across languages and follows the page: the daily
  set and local "new set" questions are stored as pair ids and resolved through
  the current page's pool, so a language switch or reload re-renders them in
  that language. AI-written sets are tagged with the language they were
  generated in; if an unfinished one is opened on another language page, the
  scored rounds are kept and the remaining rounds are redrawn from the local
  pool in the new language.

## Chrome

- Header: brand, AI status/connect, language selector, share, GitHub, AI
  settings.
- Footer: share, contact, GitHub.
- Contact sheet posts to the same shared endpoint as the other `-ai` projects.
- JSDoc comments and inline comments explain the logic, especially scoring,
  crowd binning, reply parsing/validation and the fresh-set flow.

## Comparisons format

`src/lib/pairs.js` is the pool, in play order: day 1 takes the first five, day 2
the next five, and so on from the local date in `EPOCH` (`src/lib/game.js`).
When the pool runs out, each further lap is a seeded reshuffle, so the game never
stops. **Add new ones at the end** so the days already played keep theirs.

Each sizes B against A: `r` is how many times bigger B is, between 1.5 and
10,000. Each side has a name, a Lucide icon (add it to `src/lib/icons.js`) and
the value shown after the reveal. `how` is one line to read after the reveal
and `url` is the source.

Each non-English locale has a translation table in `src/data/pairs/<lang>.json`
keyed by pair `id`, with the translated question (`q`), side names/values
(`a`, `b`), explanation (`how`) and display answer (`show`, when the English
entry has one). Missing entries or fields fall back to English, so a new pair
works before its translations are added.

## Everyone's guesses

The Worker answers `POST /api/guess` with `{ day, id, guess, player }`: it
keeps one guess per player per comparison in D1 (bucketed to a twentieth of a
power of ten) and replies with how many players chose each bucket. It needs a
D1 database bound as `DB`, declared in `wrangler.jsonc`: deploying to Freebuff
Sites creates it. The table is created on first use. Without `DB` the game
still works and the crowd is hidden. AI questions use a short hash id
(`ai…`) that passes the Worker's id check.

## Build and publish

```sh
npm run build
```

The build produces `dist/`; `worker/index.js` serves it through Freebuff
Sites' `ASSETS` binding (`deploy.json`) and answers `/api/guess`.
