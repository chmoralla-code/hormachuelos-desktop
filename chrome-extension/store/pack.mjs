// Builds the Chrome Web Store upload: chrome-extension/store/dist/hormachuelos-chrome-<version>.zip
//
//   node chrome-extension/store/pack.mjs
//
// The zip holds only what the extension runs (no README, tests or store
// notes), with manifest.json at its root. The manifest's `key` is left out:
// the store refuses it and gives the item an id of its own.
import { crc32, deflateRawSync } from "node:zlib";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const SHIPPED = [
  "background.js",
  "cloud.js",
  "relay-crypto.js",
  "vendor/supabase.js",
  "captions.js",
  "devices.js",
  "problems.js",
  "keys.js",
  "refs.js",
  "panel-model.js",
  "sidepanel.html",
  "sidepanel.css",
  "sidepanel.js",
  "icons",
];

const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
delete manifest.key;
const entries = [["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2) + "\n")]];
for (const name of SHIPPED) {
  for (const file of walk(join(root, name))) {
    const name = relative(root, file).split("\\").join("/");
    entries.push([name, storeCopy(name, readFileSync(file))]);
  }
}

/**
 * The unpacked copy keeps its dev-only parts (the `evaluate` the live tests
 * check pages with); the store copy runs no code it did not ship with, so they
 * are cut from it here.
 */
function storeCopy(name, bytes) {
  if (name !== "background.js") return bytes;
  const text = bytes.toString("utf8").replace(/^[ \t]*\/\/ dev-only:start[\s\S]*?\/\/ dev-only:end[^\n]*\n/gm, "");
  if (/dev-only|case "evaluate"/.test(text)) throw new Error("background.js: a dev-only part was not cut from the store copy");
  return Buffer.from(text);
}

const out = join(here, "dist", `hormachuelos-chrome-${manifest.version}.zip`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, zip(entries));
console.log(`${relative(process.cwd(), out)} (${entries.length} files: ${entries.map(([name]) => name).join(", ")})`);

function walk(path) {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).sort().flatMap((name) => walk(join(path, name)));
}

/** A plain deflate zip. Every entry carries the same fixed date, so the same files make the same zip. */
function zip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const nameBytes = Buffer.from(name, "utf8");
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4); // version needed
    head.writeUInt16LE(0x0800, 6); // UTF-8 names
    head.writeUInt16LE(8, 8); // deflate
    head.writeUInt16LE(0, 10); // 00:00
    head.writeUInt16LE(33, 12); // 1980-01-01
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBytes.length, 26);
    head.writeUInt16LE(0, 28);
    local.push(head, nameBytes, packed);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4); // made by
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(0, 12);
    entry.writeUInt16LE(33, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += head.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
