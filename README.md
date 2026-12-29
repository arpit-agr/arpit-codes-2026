# arpit.codes

Personal portfolio: a static Eleventy site with hand-written CSS, bundled by Lightning CSS.

- `npm start`: dev server
- `npm run build`: house rules (`test/`), the build, then checks on the built site. Netlify runs this, so a failed test stops a deploy
- `npm test`: checks the formatting, then runs the build
- `npm run verify`: opens every page in Chromium and WebKit and compares it with the saved baseline (about 7 minutes)
- `npm run share-image`: takes the share image again from `design/share-image.html`

Content is in `src/_data/` and `src/projects/`.
