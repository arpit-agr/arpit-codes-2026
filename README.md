# arpit.codes

Personal portfolio. Eleventy 3 static site, Lightning CSS for bundling.

## Commands

- `npm start` — dev server with watch
- `npm run build` — production build to `_site/`
- `npm run preview` — serve the built `_site/` on :8080
- `npm run clean` — remove `_site/`
- `npm run format` — run Prettier on all files
- `npm run format:check` — check formatting without writing

To check a change the way a visitor would meet it, in Chromium and WebKit, use the
[verify skill](.claude/skills/verify/SKILL.md).

## Layout

- `src/index.njk` — the homepage; just includes the sections in order
- `src/projects/` — the case studies, one file each. The file name is the project's
  `slug` in `projects.js`; `projects.11tydata.js` joins the two
- `src/404.njk` — the page Netlify shows for an address it can't find
- `src/_includes/base.njk` — page shell and meta
- `src/_includes/case-study.njk` — the shell of a case study: title, facts, picture,
  links to the others
- `src/_includes/sections/` — the homepage sections; edit the page copy here. The
  contact section also closes every case study
- `src/_includes/components/` — reusable Nunjucks partials, plus the `sectionContent`
  macro (`section-content.njk`) that renders a section's sidebar heading and content
- `src/_data/` — content (`projects.js`, `writing.js`, `socials.js`, `site.js`); edit
  here to update the site. `css.js` is not content — it's the stylesheet build, see
  Cache-busting below
- `design/share-image.html` — the source of the share image, see below
- `src/assets/styles/` — see CSS section below
- `src/assets/img/projects/` — project thumbnails (referenced by `projects.js`)
- `src/assets/img/case-studies/` — crops of the finished sites, captured at phone width
  and three times the size, so they stay sharp

## CSS

**Entrypoints** are the files at the top level of `src/assets/styles/` without a leading underscore — currently `index.css` and `print.css`. Everything else, including every file nested in the subfolders below, is a **partial**: prefixed with `_`, pulled into an entrypoint via `@import`, and never emitted as a file of its own.

Only entrypoints are written to `_site/`, under a content-hashed name — see Cache-busting below.

Cascade layer order, defined in `_layers.css`:

```
reset → theme → compositions → components → utilities → exceptions
```

- **theme/** — design tokens (type scale, space scale, colors, semantic vars)
- **compositions/** — layout primitives à la Every Layout (`.sidebar`, `.cluster`, `.flow`, etc.)
- **components/** — page-specific styles (`.site-header`, `.project-list`, etc.)
- **utilities/** — single-purpose helpers (`.region`, `.text-balance`, type steps)
- **exceptions/** — page- or context-scoped overrides (currently homepage-only)

## Cache-busting

Stylesheets ship as `/assets/styles/index.<hash>.css`, where the hash is derived
from the bundled CSS itself. Change any partial and the filename changes, which
is what lets `netlify.toml` cache them for a year (see Caching below) — a changed
stylesheet is always a new URL, so a stale one can never be served.

**The awkward bit:** the filename contains a hash _of the file's own contents_,
so the content has to exist before the name can be chosen. Eleventy normally
works the other way round — it picks the output path (`permalink`) first, then
renders the content (`compile`). So the bundling can't live in `compile`; by then
the path is already fixed. It moved to `src/_data/css.js`, because Eleventy loads
everything in `_data/` before it processes any template.

That file bundles each entrypoint once per build and returns a lookup table which
the three consumers below all read from:

```
                      src/assets/styles/
                   index.css + its partials
                              │
                              ▼
                  ┌────────────────────────┐
                  │    src/_data/css.js    │   bundle → hash → url
                  └────────────────────────┘
                              │
                     css.index = { code, url }
                     css.print = { code, url }
                              │
             ┌────────────────┼─────────────────┐
             ▼                ▼                 ▼
     styles.11tydata.js  eleventy.config.js  base.njk
         permalink            compile        {{ css.index.url }}
             │                │                 │
      where it's written  what's inside   what the HTML links to
             └────────────────┴─────────────────┘
                              │
                              ▼
             _site/assets/styles/index.9b610a55.css
```

- **`src/_data/css.js`** — reads the entrypoints, bundles each one with Lightning
  CSS (following `@import`s, minifying, applying browserslist targets), takes a
  SHA-256 of the result, and returns `{ code, url }` per entrypoint. Because it
  sits in `_data/`, Eleventy hands that table to every template as `css`.
- **`src/assets/styles/styles.11tydata.js`** — a _directory data file_: the
  `<foldername>.11tydata.js` convention applies its data to every template in
  that folder **and all its subfolders**. Its `permalink` looks the current file
  up in the table and returns the hashed path. Partials aren't in the table, so
  it returns `false` — Eleventy's way of saying "write no file for this."
- **`eleventy.config.js`** — the `css` extension no longer bundles anything. It
  returns `data.css[name].code`, the exact string that was hashed.

Because the hash and the bytes both come from that one bundle call, the URL and
the file contents cannot drift apart.

### Gotchas

- **Don't use `page.fileSlug` to look up an entrypoint.** For any `index.*` file
  it resolves to the _parent directory_ name (`styles`), not `index`, so the
  lookup silently misses and no CSS is emitted. `styles.11tydata.js` derives the
  key from `page.inputPath` instead.
- **A non-underscore `.css` file anywhere below the top level fails the build**,
  with an error naming the file and restating the rule. It's deliberate: such a
  file is almost always a partial missing its underscore.
- **`_site/` accumulates superseded stylesheets** across repeated `npm run build`
  runs, since the name changes with the content. `npm run clean` clears them.
  Deploys are unaffected — Netlify builds a fresh publish directory each time.

### Dev vs production

Hashing only happens when `ELEVENTY_RUN_MODE` is `build`, which Eleventy sets
itself. Under `npm start` the names stay stable (`index.css`), because otherwise
every keystroke would leave another orphaned stylesheet in `_site/`.
`npm run preview` serves the output of a real build, so the hashed paths are
still exercised locally.

### Adding an entrypoint

Drop a non-underscore `.css` file at the top level of `src/assets/styles/` and
link it as `{{ css.<filename>.url }}`. Everything else is automatic — the file is
picked up, bundled, hashed and emitted with no config change.

## Caching

`netlify.toml` sets `Cache-Control` per path. Netlify's default is
`public, max-age=0, must-revalidate` with an ETag, and its CDN cache is purged on
each deploy, so only paths that can safely outlive a deploy are overridden:

- `/img/*` (eleventy-img output) — one year, `immutable`; filenames are content-hashed
- `/assets/fonts/*` — one year, `immutable`; **rename the file** when a font changes
- `/assets/styles/*` — one year, `immutable`; filenames are content-hashed (above)
- `/assets/img/*`, favicons — one day, then serve stale while revalidating

Rules must not overlap: Netlify combines the headers of every matching rule, so a
path matched twice gets two `Cache-Control` values.

## Security headers

`netlify.toml` also sends a Content Security Policy that allows only this site's own
styles, fonts and pictures, and no scripts. Adding a script, an embed or an analytics
snippet means changing that policy. Netlify's own toolbar on deploy previews is
blocked by it too.

## The spine

From 80rem, a bar runs down the page from the stem of a letter in the `h1`: the I of
ARPIT on the homepage, the D or B of the project's name on a case study. To place a
new case study's title, set `stem` in its front matter: `line` is the line of
`titleLines` with the letter, and `at` is how far into that line its stem starts, in
em. The letter needs a straight left side (B, D, E, F, H, I, K, L, N, P, R). For `at`,
measure the text before it in the display font and add 0.038, the space to the left of
the stem. `components/_spine.css` has the rest.

## Share image

`src/assets/img/share-image.png` is a 1200 × 630 screenshot of
`design/share-image.html`. After changing the page, open it in a browser at that size,
save a new screenshot over the old one, and update `og:image:alt` in `base.njk` if the
words changed.

## Formatting

Prettier is the only formatter. `.prettierrc.json` configures it; `.editorconfig` keeps non-Prettier-aware tools aligned. `.njk` is handled via `prettier-plugin-jinja-template`.

Zed format-on-save is configured in `.zed/settings.json` for CSS, JS, and JSON. `.njk` is **not** formatted on save — Zed's HTML handling fights template syntax. Run `npm run format` before committing changes to `.njk` files.

## Conventions

- Add a project: append to `src/_data/projects.js` and drop a thumbnail in
  `src/assets/img/projects/`. For a case study, add `featured: true`, a `slug` and
  `src/projects/<slug>.njk`
- Add a post to the Writing section: append to `src/_data/writing.js`
- Add a social link: append to `src/_data/socials.js`
- Add an icon: drop an SVG in `src/_includes/icons/<slug>.svg` and `{% include 'icons/<slug>.svg' %}`
- New layout pattern → `compositions/`. New page-specific styling → `components/`. One-off → `exceptions/`
- Workarounds get a dated comment naming the bug and the version that fixed it (see `_exceptions.css` for the pattern)
