# Free resources a page can load

Everything here is free, needs no account or API key, and loads straight from
a link in the page. Every link below was opened and answered on 2026-10-20.
Pin the version shown - never `@latest`, which can change under a finished
page. Trimmed from Brad Traversy's design-resources-for-developers list (MIT
License, https://github.com/bradtraversy/design-resources-for-developers) to
the entries a coding run can actually use.

Improve's website styles (a request that says "Build it in the ... style")
each name one choice from every section below. When the request carries a style, use exactly what
it names; otherwise pick here, after `type-color.md`.

## Fonts

- **Google Fonts** - one `<link>` for both families:
  `https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@600;700&family=Inter:wght@400;500;600&display=swap`.
  Checked families: Inter, Plus Jakarta Sans, Space Grotesk, Archivo,
  Outfit, DM Sans, Instrument Serif, Fraunces, Bricolage Grotesque,
  JetBrains Mono, IBM Plex Mono, Libre Caslon Text.
- **Fontshare** (free display faces such as Satoshi, General Sans, Clash
  Display): `https://api.fontshare.com/v2/css?f[]=satoshi@400,500,700&display=swap`.
- **Bunny Fonts** (the Google Fonts families, served without tracking - use it
  when the user cares about privacy):
  `https://fonts.bunny.net/css?family=inter:400,600`.

Two families at most, as `type-color.md` says.

## Icons

One icon set per page. All are outline styles that match the "inline SVG,
stroke" rule in `imagery-motion.md`.

| Set | Load | Use |
|---|---|---|
| Lucide | `<script src="https://cdn.jsdelivr.net/npm/lucide@0.460.0/dist/umd/lucide.min.js"></script>` | `<i data-lucide="arrow-right"></i>`, then `lucide.createIcons()` |
| Tabler | `<link href="https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.19.0/dist/tabler-icons.min.css" rel="stylesheet">` | `<i class="ti ti-map-pin"></i>` |
| Phosphor | `<script src="https://unpkg.com/@phosphor-icons/web@2.1.1"></script>` | `<i class="ph ph-house"></i>`, bold: `ph-bold` |
| Iconoir | `<link href="https://cdn.jsdelivr.net/npm/iconoir@7.9.0/css/iconoir.css" rel="stylesheet">` | `<i class="iconoir-heart"></i>` |
| Remix Icon | `<link href="https://cdn.jsdelivr.net/npm/remixicon@4.3.0/fonts/remixicon.css" rel="stylesheet">` | `<i class="ri-home-line"></i>` |
| Bootstrap Icons | `<link href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css" rel="stylesheet">` | `<i class="bi bi-telephone"></i>` |
| Heroicons | one SVG file each: `https://cdn.jsdelivr.net/npm/heroicons@2.1.5/24/outline/<name>.svg` | paste the SVG inline |

Brand logos (only for services the user really uses - Facebook, GCash,
GitHub): **Simple Icons**,
`https://cdn.jsdelivr.net/npm/simple-icons@13.15.0/icons/<name>.svg`
(lower-case name, e.g. `facebook`). Logos of programming tools: **Devicon**,
`<link href="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.16.0/devicon.min.css" rel="stylesheet">`,
`<i class="devicon-react-original colored"></i>`.

Icon fonts load a whole set; for a page with five icons, pasting the five
SVGs inline is lighter.

## Pictures

Follow `imagery-motion.md`: picsum.photos for ambience only (behind the
duotone), placehold.co tiles for products, menu items and people, and
HTML/CSS mockups for app screens. Illustration libraries in the list
(unDraw, Open Peeps, Humaaans, Blush, Manypixels) are downloaded from their
sites by hand and have no stable file links - do not guess their URLs. Draw
simple shapes in inline SVG instead, or tell the user where to get one.

Section shapes (waves, dividers, blobs) are written by hand as an inline
`<svg>` path filled with a palette colour - the generator sites (SVG wave,
Shape Divider, Haikei) only produce such a path.

## Motion

Pick one library at most; CSS transitions cover most pages. Every effect is
switched off under `@media (prefers-reduced-motion: reduce)`.

| Library | Load | For |
|---|---|---|
| AOS | `<link href="https://cdn.jsdelivr.net/npm/aos@2.3.4/dist/aos.css" rel="stylesheet">` + `https://cdn.jsdelivr.net/npm/aos@2.3.4/dist/aos.js` | `data-aos="fade-up"` on sections, `AOS.init({once:true})` |
| Animate.css | `<link href="https://cdn.jsdelivr.net/npm/animate.css@4.1.1/animate.min.css" rel="stylesheet">` | `class="animate__animated animate__fadeInUp"` on hero items |
| GSAP + ScrollTrigger | `https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js`, `.../ScrollTrigger.min.js` | scroll-linked reveals, pinned sections |
| Motion | `https://cdn.jsdelivr.net/npm/motion@11.11.13/dist/motion.js` | small springy animations, `Motion.animate(...)` |
| Splitting.js | `https://cdn.jsdelivr.net/npm/splitting@1.0.6/dist/splitting.min.js` + `splitting.css` | headline words or letters animating in one by one |
| Typed.js | `https://cdn.jsdelivr.net/npm/typed.js@2.1.0/dist/typed.umd.js` | a line that types itself (a terminal, a rotating word) |
| Rough Notation | `https://cdn.jsdelivr.net/npm/rough-notation@0.5.1/lib/rough-notation.iife.js` | a hand-drawn underline or circle on one keyword |
| Swiper | `https://cdn.jsdelivr.net/npm/swiper@11.1.14/swiper-bundle.min.js` + `swiper-bundle.min.css` | swipeable product or photo rows |

Scroll reveals must not hide content before the script runs - gate the
hidden state on a `.js` class, as `imagery-motion.md` shows.

## Charts

Only for real numbers the user gave: **Chart.js**
`https://cdn.jsdelivr.net/npm/chart.js@4.4.6/dist/chart.umd.min.js`, or
**ApexCharts** `https://cdn.jsdelivr.net/npm/apexcharts@3.54.1/dist/apexcharts.min.js`.
Colour the series from the palette.
