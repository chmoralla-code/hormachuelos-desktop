# Recipe: a website

Use this for a site that exists: the user's own, running locally or live. The
film is the real page, recorded by the browser while the steps run on it. No
part of the page is redrawn.

**Start with SKILL.md's "The fast path"** - inventory from the address,
`capture-site.mjs`, `site-promo.html`, `finish-film.mjs`. It is the default
for a website ad. The recorded take below is for a film that must show the
page being used: a menu opening, a form filling, a live scroll.

## Before anything

- Which page and which address. A local dev server (`http://localhost:...`)
  is the safest; a live site needs the user's go-ahead before the recorder
  opens it and clicks in it.
- The shape: 1920x1080 for a landscape film, 1080x1920 for a phone or social
  film. The viewport is the frame.
- Consent banners and sign-in walls. On the user's own site, dismiss them as
  part of the script. On someone else's site, do not accept terms or cookies
  on the user's behalf - ask.

## The order

1. **New run folder** `video/run-<id>/`.

2. **Inventory the site** from its own project and pages:
   `node inventory.mjs <project> --out video/run-<id>/inventory.json --brand "<site name>" --kind web`
   It reads the page titles, the meta description and the h1/h2 headings of
   the HTML files. The site's own copy is then the only copy the film may use.

   Then the brief: `node make-brief.mjs --run video/run-<id> --prompt "<the user's message>" --inventory video/run-<id>/inventory.json --kind web`
   (see SKILL.md, "The brief"). The brief's shape is the viewport size.

3. **Write the script** as `video/run-<id>/actions.json`. In CSS pixels of the
   viewport:
   - `hover` shows a menu or a button state; `click` on a link or button;
     `type` into a field the user has said is fine to fill with test text;
     `scroll` with a negative `n` for down the page (positive scrolls up)
     - check the direction with the first take before trusting it.
   - Read the coordinates off the page itself: `read_page` or a
     `browser_screenshot` at the same size, not a scaled picture.
   - No submitting forms, no payments, no account changes. A film never
     sends anything.

4. **Check the script** without a browser:
   `node run-actions.mjs video/run-<id>/actions.json --run video/run-<id> --backend web --size <W>x<H> --inventory video/run-<id>/inventory.json --dry`

5. **Record:**
   `node record-take.mjs --run video/run-<id> --backend web --actions video/run-<id>/actions.json --url <address> --size <W>x<H> --app "<page title>" --inventory video/run-<id>/inventory.json`
   - `--app` is the page's title; the footage gate checks it against the title
     the recorder read from the page.
   - Chrome is found on its usual path; `--chrome <path>` or the `CHROME`
     variable names another.
   - The recorder waits for the page to load, plays the steps, and finishes
     the video when the browser closes. The raw recording is kept in the run
     folder's `raw/`.

6. **Watch the take**, then **scene, claims, render, score, retake** as in
   `recipe-desktop.md` steps 8-9.

## What this recipe does not do

- It does not capture a page behind a login the user has not provided, or a
  page that only works on a device the recorder does not have.
- It does not rebuild the site as a mock-up in the scene. The scene shows the
  take; any frame around it is decoration, not a copy of the site.
