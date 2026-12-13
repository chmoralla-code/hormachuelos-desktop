import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = fileURLToPath(new URL(".", import.meta.url));

/**
 * The phone app. It builds straight into the website so a normal deploy
 * publishes it at https://hormachuelos.com/app/ - there is no second host and
 * no second release path to keep in sync.
 */
export default defineConfig({
  root: here,
  base: "/app/",
  clearScreen: false,
  build: {
    outDir: fileURLToPath(new URL("../website/app", import.meta.url)),
    emptyOutDir: true,
    target: "es2021"
  }
});
