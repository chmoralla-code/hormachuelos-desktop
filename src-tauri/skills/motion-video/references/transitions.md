# Shader transitions — the gl-transitions tier

`assets/gl-transitions.js` vendors a curated set of the MIT gl-transitions
collection — GLSL wipes that run on the GPU and produce looks no CSS transform
can fake (directional warps, displacement, page curls, film burns). They are a
**flourish, not a boundary**: `film-grammar.md`'s cut-the-curve stays the
default seam. Spend shader transitions where the cut itself is the statement —
the worlds reel, a chapter shift, an arrival.

## Wiring

```html
<script src="gl-transitions.js"></script>
<script src="motion.js"></script>
<canvas id="wipe" width="1080" height="1920"></canvas>
<script>
window.ready = (async () => {
  await document.fonts.ready;
  const draw = M.glWipe(
    document.getElementById("wipe"),
    "directionalwarp",
    imgA,              // HTMLImageElement | HTMLCanvasElement | HTMLVideoElement
    imgB,
    { /* optional param overrides, see params below */ }
  );
  window.__drawWipe = draw;
})();
window.seek = (t) => {
  // p eases 0 -> 1 across the seam window; the canvas IS the frame content
  const p = M.tween(t, A, B, 0, 1, M.ease.inOutQuad);
  window.__drawWipe(p);
};
</script>
```

- `progress` is a pure function of `t` — deterministic, seek-safe by
  construction. Ease it; `inOutQuad` is the honest default, `inOutExpo` for a
  snap through the midpoint.
- Videos as sources re-upload each frame — a shader wipe between two PLAYING
  films is legal (film-in-film, montage reveals).
- The canvas composites like any element: frame it inside `M.browser`/
  `M.phone`, or let it be the full-bleed stage for a world-to-world cut.
- DOM elements cannot be textures — rasterize first (screenshot of the layer)
  or keep DOM layers for the CSS-seam techniques in `film-grammar.md`.

## The curated set

| Name | Look | Spend it on |
| --- | --- | --- |
| `directionalwarp` | The image shears along a direction and resolves — momentum made visible | World-to-world cuts riding the current |
| `CrossZoom` | Push through a strong zoom blur into the next surface | The "deeper into the same thought" seam |
| `LinearBlur` | Directional motion blur into the wipe | Speed reads, product reveal pushes |
| `GlitchDisplace` | Blocks displace in a glitch flash | Loud/technical worlds, beat-drop swaps |
| `InvertedPageCurl` | The page curls back like paper | Editorial/print worlds, chapter turns |
| `FilmBurn` | The frame burns away like exposed film | Painted/loud worlds, end-of-reel exits |
| `DoomScreenTransition` | The screen melts downward like Doom | Retro/game worlds, comic transitions |
| `GridFlip` | Tiles flip in a grid cascade | Technical/modular worlds, dashboards |
| `Swirl` | The surface swirls into the next | Painted worlds, dreamlike handoffs |
| `WaterDrop` | A ripple spreads through the wipe | Ink wash, fluid/organic brands |
| `luminance_melt` | Bright regions melt first, dark follows | Classy dissolves, photo-led footage |
| `displacement` | Perlin-noise organic dissolve | Textured surfaces, collage worlds |
| `TVStatic` | Analog static bursts across | CRT/retro systems, signal-loss jokes |
| `morph` | Soft warp blend between surfaces | Same-surface state swaps |

Each entry carries sensible defaults; override via `params`
(`M.glWipe(canvas, "CrossZoom", a, b, { strength: 0.6 })`). Full names and
params: `gl-transitions.js` maps `name -> { glsl, params, types }`.

## Rules

- One shader transition per beat seam at most — two in a row reads as a demo
  reel of effects, not a film.
- Match the wipe's direction to the film's current when it has one
  (`directionalwarp`, `LinearBlur`); non-directional looks (burn, static,
  ripple) ride anywhere.
- `whoosh` or `stamp` under the midpoint — the seam needs an audible cause.
- Keep the mid-frame readable: shader wipes spend ~0.5-0.9s, and the peak
  `progress≈0.5` frame is the messiest — check it in stills.
