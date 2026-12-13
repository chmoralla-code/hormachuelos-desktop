---
name: speed-up-site
description: Make a slow website or web app load and run faster - images, fonts, scripts, caching, bundle size and Core Web Vitals - and prove it with before/after Lighthouse scores.
---

# Speed up a site

## Measure first
- Run Lighthouse (Chrome DevTools, or `npx lighthouse <url> --view`) or
  PageSpeed Insights on the slow page, mobile mode. Note Performance score,
  LCP, CLS and INP, and the top suggestions. Measure again after the fixes.

## Biggest wins, in order
1. **Images** (usually the main cause): convert to WebP/AVIF, resize to the
   size actually shown (no 4000 px photo in a 400 px box), compress, set
   `width`/`height`, `loading="lazy"` below the fold, and
   `fetchpriority="high"` on the main hero image.
2. **Fonts**: at most 2 families and the weights used; `font-display: swap`;
   preconnect to Google Fonts or self-host.
3. **JavaScript**: remove unused libraries, load third-party scripts
   (chat widgets, pixels, analytics) with `defer`/`async` or after load,
   split big pages (dynamic `import()`), avoid shipping a whole UI library
   for one component.
4. **CSS**: remove unused frameworks/styles; avoid huge render-blocking
   files.
5. **Caching and hosting**: serve through a CDN (Vercel/Netlify/Cloudflare),
   long cache headers for hashed assets, gzip/brotli on.
6. **Layout shift**: reserve space for images, ads and embeds so the page
   does not jump.

## Apps and data
- Load only the data shown (pagination, `select` the needed columns), add
  database indexes for slow queries, avoid request waterfalls (fetch in
  parallel), show skeletons while loading.

## WordPress
- A caching plugin (LiteSpeed Cache/WP Rocket), image optimization plugin,
  fewer plugins, a lighter theme.

## Report
Before vs after scores and load time, what changed, and anything left that
needs the user's decision (e.g. removing a heavy chat widget).
