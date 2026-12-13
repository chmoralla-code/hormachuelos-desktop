import { defineConfig } from "vite";

export default defineConfig({
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    // Unlock SharedArrayBuffer so local Parakeet/Whisper WASM runs multi-threaded
    // across CPU cores without blocking external images or preview frames.
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless"
    },
    watch: {
      ignored: [
        // Every cargo output folder, not only `target`: this repo also builds
        // into `target-ship` and `target-test`, and a watcher that only knew
        // `target` died with EBUSY the moment one of those compiled.
        "**/src-tauri/target*/**",
        "**/src-tauri/**/target*/**",
        // The marketing site is a separate static folder; watching its images
        // can trip the file watcher (EBUSY) while a file is being written.
        "**/website/**",
        // A knowledge graph mapped into the repo writes and renames temp files
        // there while it works - the same EBUSY, and it killed the dev server.
        "**/graphify-out/**",
        // The app's own work folder: screenshots, and the Chrome profile a
        // video render writes there, locked a file mid-watch the same way.
        "**/.hormachuelos/**",
        // Release builds and test stages copy the app under .claude/ (phone
        // release, picker stage). A tsconfig there made Vite clear its
        // dependency cache mid-session, so open pages lost their 3D view.
        "**/.claude/**",
        // Release artifacts (NSIS/AppImage/deb) can lock while being packaged.
        "**/release/**"
      ]
    }
  },
  css: { postcss: { plugins: [] } },
  // The Device tab's 3D frame imports these only when it opens. Unlisted, the
  // dev server bundled them on first use under a new version tag, and the open
  // page's request for the old tag failed ("Failed to fetch dynamically
  // imported module"). Dev server only; the built app is unaffected.
  optimizeDeps: {
    include: [
      "three",
      "three/examples/jsm/loaders/GLTFLoader.js",
      "three/examples/jsm/libs/meshopt_decoder.module.js",
      "three/examples/jsm/controls/OrbitControls.js"
    ]
  },
  // The speech worker (whisper-worker.ts) loads its runtime in pieces, which
  // the default one-file worker format cannot hold.
  worker: {
    format: "es",
    // Transformers.js points the runtime at jsDelivr (wasmPaths), so the copy
    // Vite emits from onnxruntime-web's own `new URL(...wasm)` is never loaded:
    // 25 MB of dead weight in every download, and it pushed the Linux AppImage
    // past the site's 99 MB file limit.
    plugins: () => [
      {
        name: "drop-unused-ort-wasm",
        generateBundle(_options, bundle) {
          for (const name of Object.keys(bundle)) {
            if (/ort-wasm[^/]*\.wasm$/.test(name)) delete bundle[name];
          }
        }
      }
    ]
  },
  build: {
    target: "es2021",
    outDir: "dist",
    rollupOptions: {
      input: {
        main: "index.html",
        // The takeover frame is its own page: a transparent, always-on-top
        // window that shows the software's pointer while it drives this PC.
        overlay: "overlay.html"
      }
    }
  }
});
