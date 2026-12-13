---
name: web-design
description: Build a website, landing page, portfolio or marketing site that looks designed, not AI-generic - layout patterns, font pairings, color tokens, imagery and motion, verified by screenshot. For data-dense apps use app-ui.
---

# Web design

The failure mode to avoid is *generic*: centered hero + purple gradient + three
icon-cards is what every model produces by default. A designed page makes one
strong choice per layer - palette, type, layout rhythm - and commits to it.

## Workflow

1. **Read `references/anti-generic.md` first.** It lists the default-AI tells.
   Every choice below exists to avoid them.
2. **Pick the design system before writing markup.** Open
   `references/type-color.md` and take one complete token palette and one font
   pairing - copy them verbatim, then adjust only if the user gave brand
   colors. Never invent colors ad hoc while coding.
3. **Choose layout patterns per section** from `references/layout-patterns.md`.
   Pick 3-4 different patterns for the page's sections so the rhythm varies;
   a page where every section is "heading + centered card row" reads as one
   repeated block.
4. **Write real copy.** The headline says what the thing is or does for the
   reader in the user's own market and voice - never "Welcome to", never a
   placeholder sentence. Invent plausible specifics (product names, prices,
   hours, district names for PH businesses) rather than leaving `Lorem` or
   `Your text here`.
5. **Imagery and motion** come from `references/imagery-motion.md`: real photo
   URLs that resolve, inline SVG icons, scroll-reveal and hover states. For
   motion feel beyond these recipes - video work, bigger moves - open
   `motion-video`'s `references/motion-principles.md` via `use_skill`.
   Fonts, icon sets and animation libraries that load from a link (pinned,
   free, checked) are in `references/free-resources.md`. When the request
   names a style ("Build it in the ... style"), use exactly its colours,
   fonts, icons, sections and motion.
6. **Build, then verify.** Screenshot with `take_screenshot` (headless,
   invisible to the user) at width 375 and 1280. Run the diagnosis table
   below against the screenshots and fix what it catches - then shoot again.
   Do not call it done on code review alone.

## Defaults when the user gave nothing

- Single `index.html` with inline `<style>` unless the project has a stack.
  One Google Fonts `<link>` for the chosen pairing. No framework for a page.
- CSS custom properties for all colors/spacing - one `:root` block, no hex
  scattered through rules.
- Mobile first: write the 375px layout, add `@media (min-width: 768px)` and
  `1024px` for desktop. Nothing may overflow horizontally at any width.
- Container `max-width: 1120px` with `padding: 0 24px`; sections get
  `padding: 80px 0` desktop / `48px 0` phone.
- If the user asks for Tailwind or the project uses it, the same rules apply -
  arbitrary values (`text-[17px]`, `tracking-[-0.02em]`) over default scales
  when the default looks generic.

## Done bar - all must hold in the screenshot

- The page would not be mistaken for a template: one distinctive thing per
  section (asymmetric grid, oversized type, a real photo treatment, a
  horizontal scroll row, an editorial text column).
- Type has hierarchy: hero headline visually dominates; body text is
  secondary; labels/eyebrows are tertiary (small caps or muted).
- Every interactive element shows a hover/focus state; primary action is one
  color used consistently.
- No emoji used as icons, no broken images, no `Lorem ipsum`, no section
  that is an empty box waiting for content.
- Light text sits on a background dark enough to read it (and vice versa) -
  check the actual screenshot, not the code.

## Diagnosis - match the screenshot, apply the fix

| Screenshot looks like | Cause | Fix |
|---|---|---|
| A template every model makes | centered hero, gradient, icon-circle cards | Read `anti-generic.md`; change hero pattern and one section layout |
| Text hard to read over a photo | no scrim | `linear-gradient(rgba(0,0,0,.45),rgba(0,0,0,.55))` overlay or solid text panel |
| Wall of same-weight text | no type hierarchy | apply the type scale from `type-color.md`: hero ≥44px, body 16-18px, labels 12-13px tracked |
| Everything gray/washed | muted color used for body text | body uses `--text`, muted only for meta text |
| Sections blur together | same bg + same card grid everywhere | alternate one section bg (tinted or dark) and change its layout pattern |
| Looks dead/static | zero transitions | add hover lifts + scroll reveal from `imagery-motion.md` |
| Cheap/dated | emoji icons, stock drop shadows, rounded-2xl on everything | inline SVG icons, `border:1px solid` over shadows, consistent `12px` or `4px` radius |
| Overflowing/cut off on phone | fixed widths | remove `width:` on containers, use `max-width` + grid `minmax()` |
| Broken image icons | guessed photo URL | replace with a working source per `imagery-motion.md` or a CSS/SVG visual |
| Whole sections blank in screenshot | scroll-reveal hidden state, not a layout bug | scroll to the page bottom, wait, re-shoot - or the reveal isn't `.js`-gated (fix per `imagery-motion.md`) |
| Photos show wrong subjects | picsum content is random | product/menu/person images → placehold.co tiles or composed visuals; picsum only behind the duotone treatment |
| "Looks fine" but forgettable | nothing distinctive | add one bold move: oversized display type, a duotone photo, an off-grid element |

## Route other work

- Data-dense app UI (dashboard, admin, tables, forms): `app-ui` skill.
- Games / 3D: `threejs-3d`, `game-2d`.
- Philippine-business landing pages specifically: `landing-page-ph` adds
  market conventions (Messenger/GCash, peso pricing); still apply this
  skill's design rules on top.
- The verify loop itself: `visual-qa`.
