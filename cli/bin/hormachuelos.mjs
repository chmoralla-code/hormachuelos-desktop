#!/usr/bin/env node
// The `hormachuelos` command. Everything lives in src/main.mjs; this shim only
// turns the promise into an exit code.

import { main } from "../src/main.mjs";

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code ?? 0;
  },
  (error) => {
    console.error(`HORMACHUELOS CLI failed: ${error?.stack ?? error}`);
    process.exitCode = 1;
  }
);
