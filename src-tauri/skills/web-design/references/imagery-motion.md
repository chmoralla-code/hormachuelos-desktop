# Imagery & motion

## Photos that actually load

Never guess an `unsplash.com/photo-<id>` URL - wrong ids ship broken images.
Know each source's real behavior:

- **picsum.photos** - real photos, always resolves, but the CONTENT IS RANDOM:
  `https://picsum.photos/seed/anything/1200/800` gives a stable photo that may
  be a landscape, a building, or a cat - never what the seed word says. Use it
  only for ambiance shots where any real photo works (hero backgrounds,
  texture), and always behind the duotone treatment below so a wrong subject
  reads as a deliberate brand visual. Never use it for product/menu/person
  images where the subject must match - a "pandesal" card showing a sunset
  reads broken.
- **placehold.co** - palette-tinted named tiles; the honest answer for
  product/menu/avatar slots when real photos don't exist yet:
  `https://placehold.co/600x450/9a3b26/faf7f2?text=Ube+Cheese&font=playfair-display`
  (bg and text colors from the palette, `font=playfair-display` pairs with
  serif headings). Reads as an intentional design choice, not a broken slot.
- **CSS/SVG composed visuals** - often the best answer: a mockup frame, a
  monogram tile, a pattern. For apps, build a real mini-UI mockup in HTML/CSS
  instead of a fake screenshot image.
- **Dead sources - do not use**: `source.unsplash.com` (shut down),
  `loremflickr.com` (401), `image.pollinations.ai` (paywalled). If the app or
  project has an image-generation pipeline, use it for subject-matched
  photos; otherwise follow the rules above.

When the user will supply real photos later, still ship tiles/visuals now so
the page looks finished, and note which `src` values to swap.

```html
<img src="https://picsum.photos/seed/bakery1/800/1000" alt="Fresh pandesal on a tray"
     loading="lazy" style="aspect-ratio:4/5;object-fit:cover;border-radius:12px">
```

Rules: every `<img>` gets `alt`, an `aspect-ratio` (no layout shift), and
`loading="lazy"` below the hero. Hero image loads eager with `fetchpriority="high"`.

**Scrim under text**: text over a photo needs
`background:linear-gradient(rgba(0,0,0,.35),rgba(0,0,0,.6))` between image
and text - check readability in the screenshot.

**Duotone** (bold move, and the fix for wrong-subject photos): wrap the img,
`filter:grayscale(1) contrast(1.08)` on the img +
`::after{content:"";position:absolute;inset:0;background:var(--brand);
mix-blend-mode:multiply;opacity:.55}` on the wrapper. Any photo becomes a
unified brand visual.

## Icons: inline SVG, stroke style

Lucide-style: `viewBox="0 0 24 24" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"`, size via
`width:22px;height:22px`. Common paths to reuse:

```html
<!-- check --> <path d="M20 6 9 17l-5-5"/>
<!-- arrow right --> <path d="M5 12h14m-6-6 6 6-6 6"/>
<!-- phone --> <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3 19.5 19.5 0 0 1-6-6 19.8 19.8 0 0 1-3-8.7A2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.2a2 2 0 0 1 2.1-.5c.9.3 1.9.6 2.8.7a2 2 0 0 1 1.7 2Z"/>
<!-- map pin --> <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>
<!-- clock --> <circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>
<!-- star --> <path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1L12 2Z"/>
<!-- cart --> <circle cx="9" cy="21" r="1.5"/><circle cx="19" cy="21" r="1.5"/><path d="M2.5 3h2l2.6 12.5a2 2 0 0 0 2 1.5h8.7a2 2 0 0 0 2-1.5L21.5 7H6"/>
<!-- message --> <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
```

Emoji are never icons. Colored icon-circle wrappers are a template tell -
bare `currentColor` SVGs in `--brand` or `--text`.

## Motion recipes (subtle, three total per page)

**Scroll reveal** - the one every page gets. The hidden state must be gated
behind a JS-set class: content must NEVER start invisible in markup, or a
no-JS reader sees blank sections and a screenshot tool captures elements
still hidden below the fold.
```css
.js .rv{opacity:0;transform:translateY(18px);transition:opacity .6s ease,transform .6s ease}
.js .rv.in{opacity:1;transform:none}
```
```js
document.documentElement.classList.add('js');
const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}}),{threshold:.15});
document.querySelectorAll('.rv').forEach(el=>io.observe(el));
```
Apply `.rv` to sections/cards; stagger siblings with `transition-delay:60ms`
steps. The `prefers-reduced-motion` rule below already force-shows `.rv`
when it matches.

**Hover lift** on cards/links: `transition:transform .18s ease,border-color .18s ease`
+ `:hover{transform:translateY(-3px);border-color:var(--brand)}` - lift via
transform and border color, not bigger shadows.

**Marquee** (optional, one): `display:flex;gap:48px;animation:mq 28s linear infinite`
on a duplicated content row + `@keyframes mq{to{transform:translateX(-50%)}}`.

**Always**: `@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}.js .rv{opacity:1;transform:none}}`.
No parallax, no cursor-follow, no autoplaying carousels - they read as
gimmicks and break on phones.

## Favicon

`<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' rx='20' fill='%23<brand-hex>'/><text x='50' y='68' font-size='55' text-anchor='middle' fill='white' font-family='sans-serif' font-weight='bold'>X</text></svg>">`
- brand initial on brand color; replace `X` and the hex (strip `#` → `%23`).
