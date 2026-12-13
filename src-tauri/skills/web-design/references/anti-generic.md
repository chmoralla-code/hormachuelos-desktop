# Anti-generic: the AI-slop tells

Every model produces the same page by default. This file is that page's
fingerprint: if your screenshot shows three or more of these, redesign that
layer before continuing. The fix column is the actual remedy, not a hint.

## Visual tells

| Tell | Why it reads as AI | Fix |
|---|---|---|
| Purple/indigo→blue gradient on hero or buttons | the default "tech" gradient | one solid brand color; if a gradient, use two adjacent hues of the brand (e.g. `#0e7a4f`→`#0a5c3c`) |
| Inter / Roboto / Poppins as the only font, all weights | zero typographic identity | a pairing from `type-color.md` - a display face for headings + a quiet body face |
| Everything `text-align:center` stacked in a column | the lazy hero | split hero: text left, visual right; or editorial left-aligned headline with a supporting column |
| Emoji as feature icons (🚀 ⚡ ✨) | not an icon system | inline SVG, 1.5-2px stroke, `stroke:currentColor`, 20-24px box |
| Icon inside a colored circle/square, ×3 in a row | the features template | icon + heading + text in a hairline-bordered row, or a numbered list, or a two-col asymmetric grid |
| `border-radius:16px`+ soft shadow on every card | "AI SaaS" look | `border:1px solid var(--border)` + `radius 8-12px`; one elevated element max per page |
| Gradient text on the headline | 2023 SaaS | solid `--text`; put color on one keyword or underline, not the whole line |
| Floating blobs / blurred circles in corners | decoration without content | texture: a subtle grid/line pattern, a real photo, or nothing |
| Glassmorphism (backdrop-blur) on multiple cards | misuse of a nav effect | blur only on a fixed/sticky nav over content - or nowhere |
| Logo-cloud of fake company names in gray circles | invented proof | real testimonials in quotes, or omit the section |
| Perfectly symmetric 3-col grid, every section | monotonous rhythm | alternate: 2-col → full-width band → asymmetric 5/7 split → list |
| `box-shadow: 0 20px 60px rgba(0,0,0,.15)` on cards | fake depth | hairline borders + `rgba(15,23,42,.06)` shadow only on hover lift |
| Pure-black `#000` text / pure-white everything | harsh, un-designed | `#0f172a`-range text on `#fafaf8`-range bg; dark sections `#111318`-range, not `#000` |
| Badge pill "✨ New" above every headline | template tic | small caps label `letter-spacing:.14em` + `font-size:12px` in brand color, no pill |
| Hard offset shadow `box-shadow:4px 4px 0` (the "sticker" look) | a costume, not depth | soft shadow with blur (`0 4px 14px -10px rgba(...)`) or a hairline border - unless the whole brief is neo-brutalist |
| A card inside a card | boxes for the sake of boxes | one container; separate inner groups with spacing or a hairline divider |
| "01 / 02 / 03" numbers on sections | fake structure | drop them, unless the order really matters (steps of a process) |
| Monospace font for a "techy" feel | costume type | monospace only for code, data or measurements |
| A pop-up/modal for something that needs no interruption | lazy container | show it inline or on its own page; keep modals for confirmations and focused tasks |
| Browser defaults left as they are: blue text highlight, gray scrollbar, default focus outline | the page looks assembled, not built | theme them from the palette: `::selection{background:var(--brand-soft)}`, `accent-color`, `:focus-visible` outline in the brand color, `scrollbar-color` |

## Copy tells

| Tell | Fix |
|---|---|
| "Welcome to X" / "Your trusted partner" | state the offer: "Same-day prints in Quezon City from ₱80" |
| "Lorem ipsum", "Feature one", "Testimonial" | write the real thing; invent plausible specifics, never leave slots |
| "Loved by 10,000+ customers" with no source | claim only what the user stated; otherwise show product specifics instead |
| Three adjectives in every heading | one concrete noun + one verb beats three adjectives |
| Button text "Learn more" / "Get started" on everything | verb + object: "See the menu", "Book a slot", "Get a quote" |

## Structural tells

- Hero → features(3 cards) → testimonials → pricing → footer with identical
  section spacing and the same centered layout = one repeated block. Vary it.
- A "Why choose us" section that repeats the features section = cut one.
- A stats bar (99%, 24/7, 1000+) of invented numbers = remove; invented
  numbers are worse than none.
- Social-share meta tags are fine; a visible "share" button row on a landing
  page is not.

## The one-bold-move rule

A designed page has at least one decision a template wouldn't make. Pick one
per build (not five):

- Display type at `clamp(3.5rem, 9vw, 8rem)` as the hero itself
- A dark hero on a light page (or the inverse - one inverted section only)
- An off-grid/overlapping image breaking the container edge
- A horizontal-scroll row of product cards on mobile
- An oversized footer wordmark (brand name at 15vw, faded)
- A real duotone photo treatment: `filter:grayscale(1) contrast(1.1)` under a
  `mix-blend-multiply` brand overlay

## Self-check before screenshot

Search your markup for: `linear-gradient` on buttons/hero text, `border-radius`
values above 16, `box-shadow` count > 2, a `box-shadow` with no blur,
`text-align:center` count, emoji characters. Any count that looks like a default, change it.
