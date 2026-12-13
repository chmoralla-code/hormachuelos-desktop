# Layout patterns

Pick 3-4 different patterns across the page - varying structure between
sections is what makes a page read as designed rather than repeated.

## Nav

```html
<nav>logo left · links center-right · one .btn-primary on the far right</nav>
```
- `position:sticky;top:0` with `background:color-mix(in srgb,var(--bg) 85%,transparent);backdrop-filter:blur(10px)` and `border-bottom:1px solid var(--border)` - the only place backdrop-blur belongs.
- Height 64px, links `.meta` size, phone: hamburger or just logo+CTA.

## Hero patterns (pick ONE)

**Split hero** - default when there's a product/photo to show:
```css
.hero{display:grid;grid-template-columns:1.1fr .9fr;gap:64px;align-items:center}
```
Left: eyebrow → h1 → .lede → button row → one-line proof. Right: a real
image block, a browser-frame mockup of the product, or a composed CSS visual.
Phone: single column, image below text.

**Editorial hero** - services, studios, anything without a screenshot:
h1 left-aligned spanning 8-9 columns, .lede in a right-hand column beside
it (`grid-template-columns:2fr 1fr;align-items:end`), thin `border-top`
above and a full-width image or metric strip below.

**Typographic hero** - bold-move option: the h1 IS the section
(`clamp(3.5rem,9vw,8rem)`), one .lede line, CTA row, nothing else. Only with
a strong font pairing; pair with an image section immediately after.

**Product-shot hero** - app/SaaS: centered h1+lede (the one place centering
is right), then a large `border-radius:12px;border:1px solid var(--border)`
screenshot/mockup `width:min(1000px,92%)` below with a slight
`box-shadow:0 24px 60px -30px rgba(15,23,42,.25)`.

## Section patterns (vary these)

**Alternating rows** - 2-3 rows of `grid-template-columns:1fr 1fr`,
image/text flipping sides each row. Better than card grids for 2-4 features
with substance.

**Hairline feature list** - features as `border-top:1px solid var(--border)`
rows: number or SVG icon + h3 + text + optional right-side link. Reads
editorial, not template.

**Bento grid** - one section max per page:
`grid-template-columns:repeat(4,1fr)` with one 2x2 cell, two 2x1, two 1x1;
`border:1px solid var(--border);border-radius:12px`, no shadows.

**Horizontal scroll row** - products/menu items:
`display:grid;grid-auto-flow:column;grid-auto-columns:min(280px,78vw);overflow-x:auto;scroll-snap-type:x mandatory`
with `scroll-snap-align:start` per card. Native on phone AND desktop.

**Metric strip** - 3-4 real numbers in a `border-top+bottom` band:
`font-size:2.4rem;font-weight:600` number over `.meta` label. Only with real
numbers from the user.

**Testimonial** - one strong quote beats a carousel: serif 1.5-2rem quote,
`border-left:3px solid var(--brand)`, attribution `.meta`. Row of three only
if real ones exist.

**Pricing** - `grid-template-columns:repeat(auto-fit,minmax(260px,1fr))`;
featured tier gets `border:2px solid var(--brand)` + small eyebrow tag, NOT
scale/shadow. Price as `font-size:2.6rem` + `/period` `.meta`. Feature list
with `✓` SVGs, CTA button per card.

**Steps** - numbered `01 02 03` in `.eyebrow`-style numerals over h3+text,
`border-top` each. For how-to-order/process.

**CTA band** - one inverted (dark) section: h2 + lede + single
`.btn-primary`. One per page, before footer.

**Footer** - `border-top`, 3-4 col grid (brand+tagline wide, links cols),
bottom row `.meta` copyright + socials. Optional oversized wordmark:
`font-size:15vw;line-height:.9;color:var(--border);font-weight:700` - bold move.

## Rhythm rules

- Alternate backgrounds: at most one `var(--surface)` and one tinted
  (`background:color-mix(in srgb,var(--brand) 4%,var(--bg))`) section besides
  the dark CTA band. Same-bg sections get `border-top` separation instead.
- Section spacing `80px` desktop / `48px` phone; heading-to-content `32-40px`.
- Grid container: `.wrap{max-width:1120px;margin:0 auto;padding:0 24px}`.
- Cards inside a section keep one pattern - no mixing bento + rows + scroll
  in the same section.
