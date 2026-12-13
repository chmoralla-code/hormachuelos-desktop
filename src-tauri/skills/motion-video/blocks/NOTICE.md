# Where the blocks came from

Every `*.html` in this folder is a block from
[heygen-com/hyperframes](https://github.com/heygen-com/hyperframes) (registry/blocks, commit `01783f3757be`),
used under the Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0).
Copyright the HyperFrames authors.

Changes made here, to every block: the GSAP CDN script tag now loads the kit's
own `gsap.min.js`; Google Fonts now load from the kit's own `fonts.js` (latin
subset, under the SIL Open Font License, as served by Google Fonts); a
`window.seek(t)` / `window.ready` shim is
added over the block's own paused timeline. Animation and layout are unchanged.

Sample content changed in some blocks: the carousels' default image paths
(named after real bands and playlists) now point to `images/card-01.jpg` and so
on, and two sample headlines no longer name the upstream tool.

Blocks that copy another company's product (its interface, logo or name) were
not brought over.

`../assets/gsap.min.js` is GSAP 3.14.2, Copyright GreenSock, used under the GSAP
Standard License (https://gsap.com/standard-license). Its header is kept intact.
