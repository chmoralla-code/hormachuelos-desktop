---
name: app-ui
description: Design a data-dense app UI - dashboard, admin, CRM, POS, inventory or booking tools with tables, forms, filters, charts and navigation. Marketing pages use web-design instead.
---

# App UI

Apps are judged on density and clarity, not wow. The bar: a working screen a
person could use daily - findable data, legible tables, complete states,
predictable navigation.

## Shell

- **Sidebar** (default for >3 sections): 240px, `var(--surface)` +
  `border-right:1px solid var(--border)`; logo top, nav items `14px` with
  20px SVG icon, active item `background:color-mix(in srgb,var(--brand) 8%,transparent)` +
  `color:var(--brand)`. Collapses to icon rail or drawer under 900px.
- **Topbar** (simple tools): 56px, title + breadcrumbs left, search/user right.
- Content area `padding:24px` on `var(--bg)`, max-width none - apps use the
  width they have; only forms/readers cap (`max-width:720px`).

## Tokens

Use the `web-design` `type-color.md` palettes - Ink blue or Deep green fit
most apps. App-specific adjustments: body `14-15px` (not 17px), tighter
line-height `1.45`, radius `6-8px`, and `--brand` reserved for actions and
active states - not decoration.

## Data tables (the core component)

```css
table{width:100%;border-collapse:collapse;font-size:14px}
th{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);
text-align:left;padding:10px 14px;border-bottom:1px solid var(--border)}
td{padding:12px 14px;border-bottom:1px solid var(--border)}
tbody tr:hover{background:color-mix(in srgb,var(--brand) 4%,transparent)}
```
- Numbers/money columns `text-align:right;font-variant-numeric:tabular-nums`.
- Status as small pill: `border-radius:999px;padding:2px 10px;font-size:12px` -
  green `#dcfce7`/`#166534`, amber `#fef3c7`/`#92400e`, red `#fee2e2`/`#991b1b`,
  gray `#f3f4f6`/`#4b5563`.
- Toolbar above the table: search input, 1-2 filter selects, primary action
  button right. Pagination or count below.
- Long lists: real-looking seeded rows (8+), not 2 demo rows.

## Forms

- Label above input, `font-size:13px;font-weight:500`; inputs `padding:9px 12px;
  border:1px solid var(--border);border-radius:6px` with `:focus{border-color:
  var(--brand);outline:2px solid color-mix(in srgb,var(--brand) 20%,transparent)}`.
- Required fields `*`; validation error `border-color:#dc2626` + red `.meta`
  message under the field - never a bare red box.
- Submit `.btn-primary`, cancel `.btn-ghost`, destructive separate and
  `#dc2626` outlined, not filled red by default.
- One column per group under 640px; related fields share a row on desktop.

## Stat cards

`grid-template-columns:repeat(auto-fit,minmax(200px,1fr))`, each
`border:1px solid var(--border);border-radius:8px;padding:16px 20px`:
`.meta` label, `28px` `tabular-nums` value, delta line (`+12%` green/`−3%` red
with tiny arrow SVG). Max 4 per row.

## Charts without a library

Bars: flex-row of divs, `height:%` + `title` attr, `var(--brand)` fill, last
or max bar in `--accent`. Donut: `conic-gradient` + center hole. Line: inline
`<svg>` `polyline` with `vector-effect="non-scaling-stroke"`. Always label
axes/legend - an unlabeled chart is decoration.

## The four states - every screen gets all four

- **Loading**: skeleton rows (`background:linear-gradient(90deg,var(--border)
  25%,var(--surface) 50%,var(--border) 75%);background-size:200% 100%;
  animation:shimmer 1.4s infinite`) shaped like the content - not a spinner.
- **Empty**: small SVG or icon, one line ("No orders yet"), one action
  ("Add your first order"). Never a blank table body.
- **Error**: inline `border-left:3px solid #dc2626` panel + retry button.
- **Success/loaded**: the actual dense content.

## Diagnosis - match the screenshot, apply the fix

| Looks like | Cause | Fix |
|---|---|---|
| A marketing page | 17px type, huge whitespace, hero section | this is an app: sidebar shell, 14px body, dense table first |
| Sparse toy demo | 2-3 rows, no toolbar | 8+ seeded rows, search+filters, pagination |
| Unreadable table | borders everywhere or none | hairline row borders only, th `.meta` uppercase |
| Buttons everywhere same | no action hierarchy | one primary per screen; row actions are quiet `color:var(--brand)` text links |
| Dead on load | no states | add skeleton/empty/error to every screen |
| Mobile unusable | fixed table width | `overflow-x:auto` on a wrapping div; sidebar becomes drawer |

## Verify

Screenshot at 1280px and 390px with real seeded data, run the table, fix,
re-shoot (`visual-qa` has the loop). A screen you can't navigate or read in
the screenshot isn't done.
