---
name: verify
description: Prove a change to this site works the way a visitor would experience it. Builds the site, opens it in real Chromium and WebKit at phone, laptop and wide sizes in light and dark mode, and checks accessibility, keyboard use, page weight, links and visual changes against a saved baseline. Use before calling any change to the site done, before opening a pull request, or when asked to verify, test or check the site.
---

# Verify the site

A change is done when a visitor would find it right, not when the build passes.
The script gathers the evidence. You still have to look at the pages.

## 1. Run it

From the repository root:

```sh
.claude/skills/verify/setup.sh
npm run -s --prefix .claude/skills/verify verify
```

`setup.sh` installs the tools and gets both browsers starting. It is quick when
they already do. A run takes about a minute a page, so give the command a timeout
of at least ten minutes.

The script builds the site from clean, serves `_site/` and writes to
`.claude/skills/verify/output/`, which git ignores:

- `summary.md`: the verdict and everything found (also printed)
- `look/`: full pages cut into readable pieces, magenta where there is no page
- `screenshots/`: the same pages whole
- `diffs/`: for each picture that changed, the changed pixels in red
- `report.json`: every measurement

| Verdict                          | Exit code | Meaning                                                          |
| :------------------------------- | --------: | :--------------------------------------------------------------- |
| PASS                             |         0 | Everything was checked and nothing changed                       |
| PASS, but parts were not checked |         2 | Nothing wrong was found, but the run could not see everything    |
| INCOMPLETE                       |         2 | A browser did not run, so the change is not verified             |
| CHANGED                          |         1 | Something differs from the baseline, so look at every difference |
| FAIL                             |         1 | Something is broken for visitors                                 |

## 2. Look

Do this on every run, even after a PASS. The script can't tell whether a page
looks right.

1. Read the pictures in `look/` that show the parts you changed, in both
   browsers, at all three sizes, in light and dark. If the change is site-wide,
   read them all.
2. For every picture listed as different, read its file in `diffs/` and the same
   name in `baseline/<platform>/screenshots/` and `output/screenshots/`. Decide
   whether you meant that change. A difference you can't explain is a bug.
3. Check that from 80rem the spine lines up with the I of "Arpit", and on the
   404 page with the I of "Nothing". On a case study it starts under the picture,
   with no gap between them. Check that no text is cut off or overlapping, and
   that both colour schemes are readable.
4. If you changed something people operate, use it yourself with a short
   Playwright script: click it, tab to it, press Enter and Escape.

## 3. Judge

- Fix every FAIL. Don't loosen a check or add an exception to get past one. If a
  check is wrong, prove it, fix the check and say so.
- "Known since the baseline" lists accessibility items that were there before.
  "axe can't decide" means nobody has measured it: look at it.
- Page weight may not grow by more than 2% without a reason you can state. The
  small payload is part of what this site claims.

## 4. Report

Say what you ran and what you saw, with numbers from `summary.md`. Always say:

- whether WebKit ran. If it did not, the change is not verified: run
  `setup.sh` and read its output.
- what is under "Not checked", and why
- which differences you looked at and meant

## The baseline

`baseline/<platform>/` holds the results the site is compared with. Save a new
one only when the visual or weight change is wanted, and commit it with the
change that caused it:

```sh
npm run -s --prefix .claude/skills/verify verify -- --save-baseline
```

To keep the repository small, its pictures are WebP files with few colours, and
dark mode is kept at laptop size only. New pictures get the same rounding before
they are compared, so a layout change still shows to the pixel, but a slight
change of colour may not. The full pictures are in `output/screenshots/`. Never
commit those.

Never save a new baseline to turn a CHANGED run into a PASS before you have
looked at each difference. In the pull request, say what changed in it.

Text is drawn differently by each operating system and browser version, so the
baseline only fits the platform it is named after. On another one, compare with
`main` on the same machine: check out `main`, save a temporary baseline, then
switch back and compare with it.

```sh
npm run -s --prefix .claude/skills/verify verify -- --save-baseline --baseline-dir /tmp/main-baseline
npm run -s --prefix .claude/skills/verify verify -- --baseline-dir /tmp/main-baseline
```

After changing the `playwright` version in `package.json`, save a new baseline
from an unchanged `main` first, on its own.

## What it checks

- **Page:** images and fonts load, no console errors, no sideways scrolling
- **Accessibility:** axe-core for WCAG 2.2 A and AA and its best practices, and no
  sideways scrolling at 320px, which equals 400% zoom
- **Keyboard:** Tab reaches everything in page order and Shift+Tab comes back.
  Each stop is on screen, uncovered and visibly focused, compared in pixels. The
  skip link and every link within the page land where they should.
- **Page weight:** compressed bytes and requests on a first visit, before and
  after scrolling, from the lightest of three visits. Chromium sometimes fetches a
  second, larger set of thumbnails; the summary lists those visits.
- **Links:** every file and anchor on the site, and external links. Only a 404 or
  410 counts as broken. Blocked or refused requests are "Not checked".
- **Visual:** full-page pictures, and the far end of every sideways scroller. Dark
  mode is compared at laptop size only, so look at the others in `look/`.

## What it can't check

- **Safari itself.** This is Playwright's WebKit, the same engine without Apple's
  own parts. On Linux it doesn't match `@supports (font: -apple-system-body)`, so
  the Safari workaround in `_exceptions.css` is off in these pictures.
- **Real phones, screen readers and slow connections.** Phone means a phone-sized
  touch screen. Sizes are measured but loading time is not.
- **Animation.** Everything runs with reduced motion so pictures are repeatable.
- **Print, forced colours and pages without JavaScript.** Check these by hand if
  you change them.
- **The live site,** including the headers in `netlify.toml`.
