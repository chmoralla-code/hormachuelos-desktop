---
name: modern-ui-design
description: Make a website or app look modern and professional - layout, spacing, typography, color, mobile-first responsive design, dark mode and polished states - instead of a plain generic page.
---

# Modern UI design

## Foundations
- **Spacing**: use one scale (4, 8, 12, 16, 24, 32, 48, 64 px). Generous
  whitespace looks premium; cramped looks cheap. Sections get 64-96 px of
  vertical padding on desktop, 48 px on phones.
- **Type**: one font family (or two at most) from Google Fonts - e.g. Inter,
  Plus Jakarta Sans, Poppins, or a serif like Fraunces for headings. Body
  16-18 px, line height 1.5-1.7, headings bold and tight (line height 1.1-1.2).
  Keep lines of text under ~70 characters.
- **Color**: one brand color, one accent at most, neutrals for the rest.
  Define them once as CSS variables (`--brand`, `--text`, `--muted`, `--bg`,
  `--surface`, `--border`). Check contrast: body text must be easy to read.
- **Consistency**: one corner radius (e.g. 12 px), one shadow style, one
  button style per role (primary, secondary).

## Layout
- Mobile first: design for 375 px wide, then add `@media (min-width: 768px)`
  and `1024px` steps. Use CSS grid/flex; no fixed widths that overflow.
- Center content in a max-width container (1100-1200 px) with side padding.
- Clear hierarchy: one main headline per screen, one primary call to action.

## Polish
- Hover, focus (visible outline for keyboard users) and active states on
  everything clickable; buttons at least 44 px tall on phones.
- Empty, loading (skeletons or a spinner) and error states - never a blank
  area.
- Real-looking content, not "Lorem ipsum"; images with `alt`, proper aspect
  ratio, `object-fit: cover`.
- Subtle motion only: 150-250 ms transitions; respect
  `prefers-reduced-motion`.
- Dark mode when the project wants it: switch the CSS variables under
  `@media (prefers-color-scheme: dark)`.

## Check
Screenshot the page at phone and desktop width (`browser_screenshot`) and
fix anything misaligned, overflowing, too small or low-contrast before
calling it done.
