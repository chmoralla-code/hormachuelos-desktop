# Type & color systems

Pick ONE palette and ONE pairing below and copy its tokens verbatim into
`:root`. Adjust only if the user gave brand colors - then keep the structure
and swap `--brand`/`--accent`.

## Palettes (copy the whole block)

**Editorial warm** - food, crafts, local services, anything human
```css
:root{ --bg:#faf7f2; --surface:#fff; --border:#e6dfd4; --text:#1c1a17;
--muted:#6f6a60; --brand:#9a3b26; --brand-ink:#fff; --accent:#2f5e4e;
--dark:#1c1a17; }
```

**Deep green** - fintech, health, eco, "serious but fresh"
```css
:root{ --bg:#f7f8f6; --surface:#fff; --border:#dde4de; --text:#101a14;
--muted:#5c6b61; --brand:#0e7a4f; --brand-ink:#fff; --accent:#d8a23a;
--dark:#0d1712; }
```

**Ink blue** - SaaS, tools, logistics
```css
:root{ --bg:#f8f9fc; --surface:#fff; --border:#e3e6ef; --text:#0f172a;
--muted:#5b6474; --brand:#1d4ed8; --brand-ink:#fff; --accent:#0d9488;
--dark:#0b1120; }
```

**Warm sand dark-brand** - cafes, resorts, PH tropical brands
```css
:root{ --bg:#fdf9f3; --surface:#fff; --border:#ece1d0; --text:#211a12;
--muted:#77694f; --brand:#b45309; --brand-ink:#fff; --accent:#0f766e;
--dark:#241c10; }
```

**Mono** - portfolios, studios, anything minimal-editorial
```css
:root{ --bg:#fafafa; --surface:#fff; --border:#e5e5e3; --text:#111;
--muted:#6b6b6b; --brand:#111; --brand-ink:#fafafa; --accent:#c2410c;
--dark:#111; }
```

**Night** - gaming, dev tools, premium/dark asks
```css
:root{ --bg:#0d0f13; --surface:#15181e; --border:#262b34; --text:#e8eaee;
--muted:#8b94a3; --brand:#e5c07b; --brand-ink:#131008; --accent:#7aa2f7;
--dark:#0d0f13; }
```

**Dark section tokens** - for ONE inverted section on a light palette:
`background:var(--dark); color:#f4f3ef;` and switch `--border` to a lighter
alpha (`rgba(255,255,255,.14)`), muted to `rgba(255,255,255,.62)`. Never
invert the whole page unless the ask is dark.

## Font pairings (one `<link>`, exact usage)

```html
<!-- Editorial serif + clean sans (pairs: warm, food, premium) -->
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
```
`h1,h2,h3{font-family:Fraunces,serif}` / body `Inter`.

```html
<!-- Grotesk display + system-feel body (SaaS, tools) -->
<link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;700&family=Inter:wght@400;500&display=swap" rel="stylesheet">
```

```html
<!-- Condensed impact (food, sports, PH street brands) -->
<link href="https://fonts.googleapis.com/css2?family=Archivo:wght@500;800;900&family=Archivo:wght@400;500&display=swap" rel="stylesheet">
```
One family, weight contrast 900 vs 400 - cheap fonts never look cheap this way.

```html
<!-- Mono accent (dev tools, technical) -->
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Inter:wght@400;600&display=swap" rel="stylesheet">
```
Mono for labels/eyebrows/prices only, sans for everything else.

```html
<!-- Serif everything (luxury, editorial, mono palette) -->
<link href="https://fonts.googleapis.com/css2?family=Libre+Caslon+Text:ital@0;1&family=Inter:wght@400;500&display=swap" rel="stylesheet">
```

Rules: never more than two families; the body font is always the quiet one;
do not use both a serif and a second display sans.

## Type scale (apply to classes, not ad hoc)

```css
.eyebrow{font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:var(--brand);font-weight:600}
h1{font-size:clamp(2.5rem,6vw,4.5rem);line-height:1.02;letter-spacing:-.03em;font-weight:600}
h2{font-size:clamp(1.9rem,4vw,3rem);line-height:1.08;letter-spacing:-.02em;font-weight:600}
h3{font-size:1.25rem;line-height:1.25;letter-spacing:-.01em}
body{font-size:17px;line-height:1.65;color:var(--text)}
.lede{font-size:clamp(1.1rem,1.6vw,1.3rem);line-height:1.55;color:var(--muted);max-width:34em}
.meta{font-size:13px;color:var(--muted)}
```

Paragraphs cap at `max-width:38em`. Headlines never center-wrap over 3 lines
- shorten the copy, not the size.

## Buttons

```css
.btn{display:inline-flex;align-items:center;gap:8px;padding:14px 26px;
border-radius:8px;font-weight:600;font-size:15px;border:1px solid transparent;
transition:transform .18s ease,background .18s ease}
.btn-primary{background:var(--brand);color:var(--brand-ink)}
.btn-primary:hover{transform:translateY(-1px)}
.btn-ghost{border-color:var(--border);color:var(--text);background:transparent}
```

One primary action per viewport. Ghost buttons never pair two styles on one
row with a third "text link" - two button styles maximum per section.
