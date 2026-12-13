/**
 * The picture marks the transcript speaks in.
 *
 * They stand in for emoji: small rounded shapes in the Codex-subagent style,
 * one family of petals, rings and bars, two tones each. A mark belongs to work,
 * never to words: a progress line gets one per kind of work, a helper line gets
 * one per helper, and the model's own prose is read plain - the emoji it writes
 * are taken out rather than drawn.
 *
 * Every mark is data - a few primitives on a 24x24 grid - so a new one costs a
 * line rather than a drawing, and nothing here depends on an emoji font.
 */

const NS = "http://www.w3.org/2000/svg";

/** A mark's own colour, a lighter tone of it, and a darker one. */
type Paint = "a" | "b" | "c";

type Op =
  | { t: "circle"; x: number; y: number; r: number; fill: Paint }
  | { t: "ring"; x: number; y: number; r: number; w: number; fill: Paint }
  | { t: "rect"; x: number; y: number; w: number; h: number; rx: number; fill: Paint; spin?: number }
  | { t: "path"; d: string; fill?: Paint; stroke?: Paint; w?: number }
  | { t: "petals"; count: number; rx: number; ry: number; radius: number; fill: Paint; spin?: number }
  | { t: "rays"; count: number; w: number; h: number; radius: number; rx: number; fill: Paint; spin?: number }
  | { t: "wedge"; from: number; to: number; r: number; fill: Paint };

interface MarkSpec {
  tone: string;
  ops: Op[];
}

/** The tones the marks share; the lighter and darker tones derive from these. */
const TONE = {
  orange: "#E0893C",
  amber: "#D9A43C",
  yellow: "#DDB33F",
  coral: "#DE6B5A",
  red: "#D65550",
  rose: "#D75789",
  pink: "#DF6C9C",
  purple: "#8A6ED5",
  violet: "#9B7ED0",
  blue: "#4B7BD9",
  azure: "#3E86D9",
  sky: "#39A6C4",
  teal: "#2BA79C",
  mint: "#4FBFA0",
  green: "#55B45A",
  lime: "#84BF4C"
} as const;

/** A shape's words, so the table below stays readable. */
const circle = (x: number, y: number, r: number, fill: Paint): Op => ({ t: "circle", x, y, r, fill });
const ring = (x: number, y: number, r: number, w: number, fill: Paint): Op => ({ t: "ring", x, y, r, w, fill });
const rect = (x: number, y: number, w: number, h: number, rx: number, fill: Paint, spin?: number): Op => ({
  t: "rect",
  x,
  y,
  w,
  h,
  rx,
  fill,
  spin
});
const path = (d: string, fill?: Paint, stroke?: Paint, w?: number): Op => ({ t: "path", d, fill, stroke, w });
const petals = (count: number, rx: number, ry: number, radius: number, fill: Paint, spin?: number): Op => ({
  t: "petals",
  count,
  rx,
  ry,
  radius,
  fill,
  spin
});
const rays = (count: number, w: number, h: number, radius: number, rx: number, fill: Paint, spin?: number): Op => ({
  t: "rays",
  count,
  w,
  h,
  radius,
  rx,
  fill,
  spin
});
const wedge = (from: number, to: number, r: number, fill: Paint): Op => ({ t: "wedge", from, to, r, fill });

/** Four rounded squares in a 2x2 grid, centred on the canvas. */
function quad(size: number, gap: number, rx: number, fill: Paint): Op[] {
  const start = 12 - size - gap / 2;
  const step = size + gap;
  return [
    rect(start, start, size, size, rx, fill),
    rect(start + step, start, size, size, rx, fill),
    rect(start, start + step, size, size, rx, fill),
    rect(start + step, start + step, size, size, rx, fill)
  ];
}

/**
 * The whole vocabulary. Names are internal; the transcript only ever shows the
 * shapes. Kept alphabetical so a mark is easy to find.
 */
const MARKS: Record<string, MarkSpec> = {
  arms: {
    tone: TONE.purple,
    ops: [
      rect(9.5, 3, 5, 8, 2.5, "a"),
      rect(13, 9.5, 8, 5, 2.5, "a"),
      rect(9.5, 13, 5, 8, 2.5, "a"),
      rect(3, 9.5, 8, 5, 2.5, "a"),
      rect(9.2, 9.2, 5.6, 5.6, 1.7, "b")
    ]
  },
  blades: {
    tone: TONE.orange,
    ops: [petals(4, 3, 5.6, 5.8, "a", 45), circle(12, 12, 2.2, "b")]
  },
  bloom: {
    tone: TONE.orange,
    ops: [petals(8, 2.5, 4.1, 6.2, "a"), circle(12, 12, 2.6, "b")]
  },
  bloom6: {
    tone: TONE.rose,
    ops: [petals(6, 3.1, 4.3, 6.2, "a"), circle(12, 12, 2.4, "b")]
  },
  branch: {
    tone: TONE.lime,
    ops: [
      rect(8.4, 6, 2.4, 12, 1.2, "a"),
      rect(9.6, 10.8, 8, 2.4, 1.2, "a"),
      circle(9.6, 4.8, 2.4, "b"),
      circle(9.6, 19.2, 2.4, "b"),
      circle(18.4, 12, 2.4, "b")
    ]
  },
  check: {
    tone: TONE.green,
    ops: [circle(12, 12, 9, "a"), path("M7.4 12.4 L10.7 15.7 L16.6 8.8", undefined, "b", 2.5)]
  },
  chip: {
    tone: TONE.azure,
    ops: [rect(3.6, 3.6, 16.8, 16.8, 3.4, "a"), rect(8.4, 8.4, 7.2, 7.2, 2, "b")]
  },
  clover: {
    tone: TONE.blue,
    ops: [circle(12, 7.5, 4.5, "a"), circle(16.5, 12, 4.5, "b"), circle(12, 16.5, 4.5, "a"), circle(7.5, 12, 4.5, "b")]
  },
  cloverDot: {
    tone: TONE.blue,
    ops: [petals(4, 3.2, 3.9, 5.4, "a"), circle(12, 12, 1.9, "c")]
  },
  crown: {
    tone: TONE.sky,
    ops: [
      ring(12, 12, 6.6, 2.3, "a"),
      circle(12, 2.6, 1.35, "b"),
      circle(18.65, 5.35, 1.35, "b"),
      circle(21.4, 12, 1.35, "b"),
      circle(18.65, 18.65, 1.35, "b"),
      circle(12, 21.4, 1.35, "b"),
      circle(5.35, 18.65, 1.35, "b"),
      circle(2.6, 12, 1.35, "b"),
      circle(5.35, 5.35, 1.35, "b"),
      circle(12, 12, 2, "a")
    ]
  },
  dial: {
    tone: TONE.azure,
    ops: [
      rect(3, 3, 18, 18, 5, "a"),
      circle(12, 6.4, 2.1, "b"),
      circle(17.6, 12, 2.1, "b"),
      circle(12, 17.6, 2.1, "b"),
      circle(6.4, 12, 2.1, "b"),
      circle(12, 12, 1.4, "b")
    ]
  },
  diamond: {
    tone: TONE.violet,
    ops: [
      rect(5.3, 5.3, 13.4, 13.4, 2.6, "a", 45),
      rect(4.6, 11.1, 14.8, 1.8, 0.9, "b", 45),
      rect(4.6, 11.1, 14.8, 1.8, 0.9, "b", -45)
    ]
  },
  dotBloom: {
    tone: TONE.rose,
    ops: [
      petals(4, 3.4, 4.6, 5.2, "a"),
      circle(17.9, 6.1, 1.4, "b"),
      circle(17.9, 17.9, 1.4, "b"),
      circle(6.1, 17.9, 1.4, "b"),
      circle(6.1, 6.1, 1.4, "b")
    ]
  },
  gems: {
    tone: TONE.purple,
    ops: [
      circle(12, 5.4, 2.7, "a"),
      circle(18.6, 12, 2.7, "a"),
      circle(12, 18.6, 2.7, "a"),
      circle(5.4, 12, 2.7, "a"),
      circle(12, 12, 2.2, "b")
    ]
  },
  glass: {
    tone: TONE.sky,
    ops: [path("M4.5 3.8 L19.5 3.8 L12 11.9 Z", "a"), path("M4.5 20.2 L19.5 20.2 L12 12.1 Z", "b")]
  },
  halo: {
    tone: TONE.yellow,
    ops: [petals(8, 2.4, 3.6, 7, "a"), circle(12, 12, 3.4, "b"), circle(12, 12, 1.8, "c")]
  },
  hash: {
    tone: TONE.purple,
    ops: [
      rect(6, 3.7, 2.7, 16.6, 1.35, "a", 18),
      rect(15.3, 3.7, 2.7, 16.6, 1.35, "a", 18),
      rect(6, 3.7, 2.7, 16.6, 1.35, "b", -18),
      rect(15.3, 3.7, 2.7, 16.6, 1.35, "b", -18)
    ]
  },
  holes: {
    tone: TONE.red,
    ops: [
      rect(3, 3, 18, 18, 4.2, "a"),
      circle(6.5, 6.5, 1.9, "c"),
      circle(17.5, 6.5, 1.9, "c"),
      circle(6.5, 17.5, 1.9, "c"),
      circle(17.5, 17.5, 1.9, "c")
    ]
  },
  launch: {
    tone: TONE.orange,
    ops: [path("M12 2.8 L19.8 12.4 L4.2 12.4 Z", "a"), rect(8.7, 12.6, 6.6, 8.4, 2.6, "b")]
  },
  leaves: {
    tone: TONE.lime,
    ops: [petals(4, 2.6, 5.4, 5.6, "a", 45), circle(12, 12, 1.8, "b")]
  },
  lens: {
    tone: TONE.red,
    ops: [circle(12, 12, 8.8, "a"), circle(12, 12, 5, "c"), circle(12, 12, 2.1, "b")]
  },
  lines: {
    tone: TONE.purple,
    ops: [rect(4.2, 5, 15.6, 2.7, 1.35, "a"), rect(4.2, 10.65, 15.6, 2.7, 1.35, "b"), rect(4.2, 16.3, 10, 2.7, 1.35, "a")]
  },
  orbit: {
    tone: TONE.teal,
    ops: [circle(12, 8.6, 5.2, "a"), circle(7.2, 15.2, 5.2, "b"), circle(16.8, 15.2, 5.2, "c")]
  },
  petal5: {
    tone: TONE.pink,
    ops: [petals(5, 3, 4.1, 6.2, "a"), circle(12, 12, 1.9, "b")]
  },
  petals4: {
    tone: TONE.coral,
    ops: [petals(4, 3.6, 4.3, 5, "a"), circle(12, 12, 3, "b")]
  },
  pinwheel: {
    tone: TONE.mint,
    ops: [petals(3, 3.5, 5.2, 5.4, "a"), circle(12, 12, 2, "b")]
  },
  quarter: {
    tone: TONE.teal,
    ops: [circle(12, 12, 9, "a"), wedge(0, 90, 9, "b"), wedge(180, 270, 9, "b")]
  },
  rays: {
    tone: TONE.green,
    ops: [rays(8, 2.6, 6.2, 8.6, 1.3, "a"), circle(12, 12, 2.6, "b")]
  },
  rings: {
    tone: TONE.green,
    ops: [ring(12, 12, 8.5, 2.1, "a"), ring(12, 12, 5.3, 2.1, "b"), circle(12, 12, 1.7, "a")]
  },
  sparkle: {
    tone: TONE.orange,
    ops: [petals(8, 1.6, 5, 7.6, "a"), circle(12, 12, 2.5, "b")]
  },
  star: {
    tone: TONE.amber,
    ops: [petals(8, 1.9, 4.6, 7.4, "a"), circle(12, 12, 3.3, "b")]
  },
  starburst: {
    // One flat coral, the way the maker draws it: no second tone, so the mark
    // reads as a brand rather than as one more work picture. Eight thick rays
    // with rounded ends around a solid hub - the maker's own shape. Sized to
    // fill the 24x24 canvas the way the reference does.
    tone: "#D97757",
    ops: [rays(8, 2.6, 6.4, 3.3, 1.3, "a"), circle(12, 12, 4.2, "a")]
  },
  stripes: {
    tone: TONE.violet,
    ops: [
      circle(12, 12, 9, "a"),
      rect(7.55, 3.9, 1.7, 16.2, 0.85, "c"),
      rect(11.15, 3.9, 1.7, 16.2, 0.85, "c"),
      rect(14.75, 3.9, 1.7, 16.2, 0.85, "c")
    ]
  },
  tiles: {
    tone: TONE.red,
    ops: [
      ...quad(7, 4, 2, "a"),
      circle(6.5, 6.5, 1.5, "b"),
      circle(17.5, 6.5, 1.5, "b"),
      circle(6.5, 17.5, 1.5, "b"),
      circle(17.5, 17.5, 1.5, "b")
    ]
  },
  wedges: {
    tone: TONE.green,
    ops: [wedge(0, 100, 9, "a"), wedge(120, 220, 9, "a"), wedge(240, 340, 9, "a"), circle(12, 12, 2.2, "b")]
  },
  whisper: {
    tone: TONE.violet,
    ops: [
      rect(3.6, 4.6, 16.8, 12.4, 4, "a"),
      path("M7.4 16.4 L7.4 21.2 L12.6 16.6 Z", "a"),
      circle(8.4, 10.8, 1.5, "b"),
      circle(12, 10.8, 1.5, "b"),
      circle(15.6, 10.8, 1.5, "b")
    ]
  }
};

/**
 * The pictures Ultra's words must not carry: emoji that always render as
 * pictures, and anything explicitly presented as one with a variation
 * selector. The joiners and keycaps that glue a sequence together go with it.
 */
const PROSE_EMOJI = /(?:\p{Emoji_Presentation}|\p{Emoji}\uFE0F)\uFE0F?[\u200D\u20E3]?/gu;

/** Mix a hex colour toward white (amount > 0) or black (amount < 0). */
function shade(hex: string, amount: number): string {
  const value = parseInt(hex.slice(1), 16);
  const mix = (channel: number): number =>
    Math.round(amount >= 0 ? channel + (255 - channel) * amount : channel * (1 + amount));
  const parts = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) =>
    mix(channel).toString(16).padStart(2, "0")
  );
  return `#${parts.join("")}`;
}

function spin(angle: number): string {
  return `rotate(${angle} 12 12)`;
}

function node(tag: string, attrs: Record<string, string | number | undefined>): SVGElement {
  const element = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== undefined) element.setAttribute(name, String(value));
  }
  return element;
}

function drawOp(op: Op, paint: Record<Paint, string>): SVGElement[] {
  switch (op.t) {
    case "circle":
      return [node("circle", { cx: op.x, cy: op.y, r: op.r, fill: paint[op.fill] })];
    case "ring":
      return [
        node("circle", {
          cx: op.x,
          cy: op.y,
          r: op.r,
          fill: "none",
          stroke: paint[op.fill],
          "stroke-width": op.w
        })
      ];
    case "rect":
      return [
        node("rect", {
          x: op.x,
          y: op.y,
          width: op.w,
          height: op.h,
          rx: op.rx,
          fill: paint[op.fill],
          transform: op.spin === undefined ? undefined : spin(op.spin)
        })
      ];
    case "path": {
      const attrs: Record<string, string | number | undefined> = { d: op.d, fill: op.fill ? paint[op.fill] : "none" };
      if (op.stroke) {
        attrs["stroke"] = paint[op.stroke];
        attrs["stroke-width"] = op.w ?? 2;
        attrs["stroke-linecap"] = "round";
        attrs["stroke-linejoin"] = "round";
      }
      return [node("path", attrs)];
    }
    case "petals":
      return Array.from({ length: op.count }, (_, index) =>
        node("ellipse", {
          cx: 12,
          cy: 12 - op.radius,
          rx: op.rx,
          ry: op.ry,
          fill: paint[op.fill],
          transform: spin((op.spin ?? 0) + (360 / op.count) * index)
        })
      );
    case "rays":
      return Array.from({ length: op.count }, (_, index) =>
        node("rect", {
          x: 12 - op.w / 2,
          y: 12 - op.radius - op.h,
          width: op.w,
          height: op.h,
          rx: op.rx,
          fill: paint[op.fill],
          transform: spin((op.spin ?? 0) + (360 / op.count) * index)
        })
      );
    case "wedge": {
      const from = ((op.from - 90) * Math.PI) / 180;
      const to = ((op.to - 90) * Math.PI) / 180;
      const x1 = 12 + Math.cos(from) * op.r;
      const y1 = 12 + Math.sin(from) * op.r;
      const x2 = 12 + Math.cos(to) * op.r;
      const y2 = 12 + Math.sin(to) * op.r;
      const large = op.to - op.from > 180 ? 1 : 0;
      const d = `M12 12 L${x1.toFixed(2)} ${y1.toFixed(2)} A${op.r} ${op.r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
      return [node("path", { d, fill: paint[op.fill] })];
    }
  }
}

/** One mark's ops, painted onto a canvas that already exists. */
function paintOps(svg: SVGSVGElement, spec: MarkSpec): void {
  const paint: Record<Paint, string> = {
    a: spec.tone,
    b: shade(spec.tone, 0.42),
    c: shade(spec.tone, -0.34)
  };
  for (const op of spec.ops) {
    for (const element of drawOp(op, paint)) svg.appendChild(element);
  }
}

/**
 * One mark as inline SVG, or null when the name is unknown - callers fall back
 * to plain text rather than leaving a hole.
 */
export function mark(name: string | undefined, size = 14, label?: string): SVGSVGElement | null {
  const spec = name ? MARKS[name] : undefined;
  if (!spec) return null;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("class", "mark");
  svg.setAttribute("data-mark", name ?? "");
  svg.setAttribute("focusable", "false");
  if (label) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", label);
  } else {
    svg.setAttribute("aria-hidden", "true");
  }
  paintOps(svg, spec);
  return svg;
}

/**
 * Take the model's emoji out of its words. Ultra draws marks for work - a tool
 * row and a progress note carry their own - but prose is read as plain text, so
 * no picture stands in a sentence. Text nodes only, and never inside code: a
 * snippet keeps the characters it actually contains.
 */
export function stripEmoji(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    if (!text.parentElement?.closest("code, pre, textarea, .mark")) targets.push(text);
  }
  for (const text of targets) {
    PROSE_EMOJI.lastIndex = 0;
    if (!PROSE_EMOJI.test(text.data)) continue;
    PROSE_EMOJI.lastIndex = 0;
    text.data = text.data.replace(PROSE_EMOJI, "");
  }
}
