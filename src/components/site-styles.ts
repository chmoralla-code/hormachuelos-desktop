// "Improve" for a website, with a ready-made style: the website twin of the
// video looks (video-prompt.ts VIDEO_LOOKS). Each style is one complete set of
// choices - colours, a font pairing, an icon set, pictures, the order of the
// sections, one bold move and the motion - so the run builds to it instead of
// guessing. Every resource is free, needs no sign-up, and loads from a link the
// page can use; they come from the web-design skill's
// references/free-resources.md (trimmed from Brad Traversy's MIT-licensed
// design-resources-for-developers list, links checked 2026-10-20).

export interface SitePalette {
  bg: string;
  surface: string;
  border: string;
  text: string;
  muted: string;
  brand: string;
  brandInk: string;
  accent: string;
  dark: string;
}

export interface SiteStyle {
  id: string;
  name: string;
  /** One line on what the style is, for the picker and the prompt. */
  blurb: string;
  palette: SitePalette;
  /** Heading and body families, and the one stylesheet link that loads both. */
  fonts: { heading: string; body: string; href: string };
  /** Which generic family the picker's little preview draws the headline in. */
  previewFont: "serif" | "sans-serif";
  icons: string;
  pictures: string;
  sections: string;
  boldMove: string;
  motion: string;
}

const GOOGLE = "https://fonts.googleapis.com/css2?family=";

export const SITE_STYLES: SiteStyle[] = [
  {
    id: "clean-saas",
    name: "Clean SaaS",
    blurb: "Calm blue and white, the product's own screen up front, clear steps and pricing",
    palette: { bg: "#f8f9fc", surface: "#ffffff", border: "#e3e6ef", text: "#0f172a", muted: "#5b6474", brand: "#1d4ed8", brandInk: "#ffffff", accent: "#0d9488", dark: "#0b1120" },
    fonts: { heading: "Plus Jakarta Sans", body: "Inter", href: `${GOOGLE}Plus+Jakarta+Sans:wght@600;700&family=Inter:wght@400;500;600&display=swap` },
    previewFont: "sans-serif",
    icons: 'Lucide - <script src="https://cdn.jsdelivr.net/npm/lucide@0.460.0/dist/umd/lucide.min.js"></script>, <i data-lucide="check"></i>, then lucide.createIcons(); stroke width 1.75',
    pictures: "a mock of the product's own screen built in HTML and CSS (no stock photos, no fake screenshots)",
    sections: "split hero (words left, product mock right) -> how it works in 3 numbered steps -> features in an uneven 5/7 grid -> pricing, only with prices the user gave -> FAQ -> a closing call-to-action band",
    boldMove: "the product mock breaks out past the hero's right edge",
    motion: 'AOS fade-up on each section (<link href="https://cdn.jsdelivr.net/npm/aos@2.3.4/dist/aos.css" rel="stylesheet"> + https://cdn.jsdelivr.net/npm/aos@2.3.4/dist/aos.js, AOS.init({once:true})) and a small lift on card hover',
  },
  {
    id: "bold-launch",
    name: "Bold launch",
    blurb: "Huge heavy type on warm paper, orange-red and black, a moving strip of features",
    palette: { bg: "#f4f1ea", surface: "#ffffff", border: "#dcd6c8", text: "#151413", muted: "#5f5a50", brand: "#e8431a", brandInk: "#ffffff", accent: "#2643e9", dark: "#151413" },
    fonts: { heading: "Archivo", body: "Archivo", href: `${GOOGLE}Archivo:wght@400;500;800;900&display=swap` },
    previewFont: "sans-serif",
    icons: 'Phosphor, bold weight - <script src="https://unpkg.com/@phosphor-icons/web@2.1.1"></script>, <i class="ph-bold ph-arrow-right"></i>',
    pictures: "the type is the picture; one photo band at most, a picsum.photos photo under the duotone treatment",
    sections: "giant headline hero -> a sliding strip of the real features -> alternating big feature rows -> one dark section with the main promise -> call to action",
    boldMove: "the hero headline at clamp(3.5rem, 9vw, 8rem), weight 900 against 400 body text",
    motion: 'the hero words rise in one by one with Splitting.js (https://cdn.jsdelivr.net/npm/splitting@1.0.6/dist/splitting.min.js and its splitting.css), a CSS marquee for the strip, and a Rough Notation underline (https://cdn.jsdelivr.net/npm/rough-notation@0.5.1/lib/rough-notation.iife.js) on one keyword',
  },
  {
    id: "dark-tech",
    name: "Dark tech",
    blurb: "Night background, gold and blue accents, a code window that types itself",
    palette: { bg: "#0d0f13", surface: "#15181e", border: "#262b34", text: "#e8eaee", muted: "#8b94a3", brand: "#e5c07b", brandInk: "#131008", accent: "#7aa2f7", dark: "#0d0f13" },
    fonts: { heading: "Space Grotesk", body: "Inter", href: `${GOOGLE}Space+Grotesk:wght@500;700&family=Inter:wght@400;500&display=swap` },
    previewFont: "sans-serif",
    icons: 'Tabler - <link href="https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.19.0/dist/tabler-icons.min.css" rel="stylesheet">, <i class="ti ti-bolt"></i>; logos of tools the project really uses from Simple Icons (https://cdn.jsdelivr.net/npm/simple-icons@13.15.0/icons/<name>.svg)',
    pictures: "a terminal or code window built in HTML (code in the system monospace stack, ui-monospace, Consolas), over a faint CSS line-grid texture",
    sections: "hero with the code window -> features, each with a short real snippet -> works-with row (only tools the project uses) -> quick start in steps -> call to action",
    boldMove: "the code window types the real install or usage command with Typed.js (https://cdn.jsdelivr.net/npm/typed.js@2.1.0/dist/typed.umd.js)",
    motion: "a soft accent-coloured border glow on hover, and sections fading in as they scroll into view",
  },
  {
    id: "soft-friendly",
    name: "Soft and friendly",
    blurb: "Cream, rose and sage, rounded friendly type, simple drawn shapes and a wavy divider",
    palette: { bg: "#fff8f3", surface: "#ffffff", border: "#f1e2d6", text: "#2b2230", muted: "#7a6b72", brand: "#d9536f", brandInk: "#ffffff", accent: "#3f8f7a", dark: "#2b2230" },
    fonts: { heading: "Outfit", body: "DM Sans", href: `${GOOGLE}Outfit:wght@500;700&family=DM+Sans:wght@400;500&display=swap` },
    previewFont: "sans-serif",
    icons: 'Iconoir - <link href="https://cdn.jsdelivr.net/npm/iconoir@7.9.0/css/iconoir.css" rel="stylesheet">, <i class="iconoir-heart"></i>',
    pictures: "simple shapes and drawings made in inline SVG in the palette colours; placehold.co tiles in the palette for any photo slot",
    sections: "friendly hero with a drawn visual -> benefits in soft hairline cards (12px corners) -> how it works -> reviews only if the user gave real ones -> FAQ -> sign-up or contact",
    boldMove: "a hand-written wavy SVG divider between the hero and the next section, filled with the surface colour",
    motion: 'gentle entrances with Animate.css (<link href="https://cdn.jsdelivr.net/npm/animate.css@4.1.1/animate.min.css" rel="stylesheet">, animate__fadeInUp) on the hero only, and a slight lift on hover',
  },
  {
    id: "minimal-portfolio",
    name: "Minimal portfolio",
    blurb: "Black and white with one orange accent, a big serif name, the work given room to breathe",
    palette: { bg: "#fafafa", surface: "#ffffff", border: "#e5e5e3", text: "#111111", muted: "#6b6b6b", brand: "#111111", brandInk: "#fafafa", accent: "#c2410c", dark: "#111111" },
    fonts: { heading: "Instrument Serif", body: "Inter", href: `${GOOGLE}Instrument+Serif:ital@0;1&family=Inter:wght@400;500&display=swap` },
    previewFont: "serif",
    icons: "almost none: a few Lucide icons for links and contact only",
    pictures: "large images of the work - the project's own images when it has them, otherwise placehold.co tiles named after each piece of work",
    sections: "name and one-line role as a huge serif hero -> selected work in two columns with short captions -> about, as one narrow text column -> contact with an email link -> footer",
    boldMove: "an oversized faded name across the footer at 15vw",
    motion: 'images uncover upward as they scroll in, with GSAP ScrollTrigger (https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js + https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/ScrollTrigger.min.js)',
  },
  {
    id: "shop",
    name: "Shop / product",
    blurb: "Warm sand and amber, product cards with order buttons, easy to buy on a phone",
    palette: { bg: "#fdf9f3", surface: "#ffffff", border: "#ece1d0", text: "#211a12", muted: "#77694f", brand: "#b45309", brandInk: "#ffffff", accent: "#0f766e", dark: "#241c10" },
    fonts: { heading: "Bricolage Grotesque", body: "Inter", href: `${GOOGLE}Bricolage+Grotesque:opsz,wght@12..96,600;12..96,800&family=Inter:wght@400;500&display=swap` },
    previewFont: "sans-serif",
    icons: 'Phosphor - <script src="https://unpkg.com/@phosphor-icons/web@2.1.1"></script>, <i class="ph ph-shopping-bag"></i>',
    pictures: "the project's own product photos when it has them, otherwise placehold.co tiles named after each product in the palette colours - never random photos for products",
    sections: "hero with one featured product -> product grid with an order or add-to-cart button on each -> delivery and payment, only the ways the user named -> reviews only if real -> FAQ -> order or contact",
    boldMove: "on phones the products sit in a sideways-swiping row (Swiper, https://cdn.jsdelivr.net/npm/swiper@11.1.14/swiper-bundle.min.js and its swiper-bundle.min.css, or CSS scroll-snap)",
    motion: "a slow zoom on product pictures on hover, and the cart or order button gives a short press response",
  },
  {
    id: "local-business",
    name: "Local business",
    blurb: "Warm cream, brick red and green, a dark photo hero with hours, map and a call button",
    palette: { bg: "#faf7f2", surface: "#ffffff", border: "#e6dfd4", text: "#1c1a17", muted: "#6f6a60", brand: "#9a3b26", brandInk: "#ffffff", accent: "#2f5e4e", dark: "#1c1a17" },
    fonts: { heading: "Fraunces", body: "Inter", href: `${GOOGLE}Fraunces:opsz,wght@9..144,500;9..144,600&family=Inter:wght@400;500;600&display=swap` },
    previewFont: "serif",
    icons: 'Tabler - <link href="https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.19.0/dist/tabler-icons.min.css" rel="stylesheet">, <i class="ti ti-map-pin"></i>',
    pictures: "a picsum.photos ambience photo under the duotone treatment for the hero; placehold.co tiles for menu items or services",
    sections: "hero saying what, where and the hours, with a call or Messenger button -> services or menu -> hours and a Google Maps embed of the address -> reviews only if real -> contact -> footer with the address",
    boldMove: "a dark photo hero on an otherwise light page",
    motion: "sections fade up gently as they scroll in; nothing else moves",
  },
];

/** The style's lines for under the task details heading. */
export function siteStyleDetails(style: SiteStyle): string[] {
  const p = style.palette;
  const tokens = `--bg:${p.bg}; --surface:${p.surface}; --border:${p.border}; --text:${p.text}; --muted:${p.muted}; --brand:${p.brand}; --brand-ink:${p.brandInk}; --accent:${p.accent}; --dark:${p.dark}`;
  const fonts =
    style.fonts.heading === style.fonts.body
      ? `${style.fonts.heading} for everything, heavy headings against light body text`
      : `${style.fonts.heading} for headings, ${style.fonts.body} for body text`;
  return [
    `- Build it in the "${style.name}" style: ${style.blurb.toLowerCase()}. Load the web-design skill; every resource below is in its references/free-resources.md. If the project already has its own brand colours or fonts, keep those and take the rest of the style.`,
    `- Colours, copied into :root: ${tokens}.`,
    `- Fonts: ${fonts} - <link href="${style.fonts.href}" rel="stylesheet">.`,
    `- Icons: ${style.icons}. No emoji as icons.`,
    `- Pictures: ${style.pictures}. Every image has alt text.`,
    `- Sections, in order: ${style.sections}.`,
    `- One bold move: ${style.boldMove}.`,
    `- Motion: ${style.motion}. All of it switches off under prefers-reduced-motion.`,
  ];
}
