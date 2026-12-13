#!/usr/bin/env node
// Releases the phone remote: the web app at hormachuelos.com/app and, with
// --apk, a new Android app that installed copies offer through their Update
// button.
//
//   node scripts/phone-release.mjs                 phone page only (the APK opens
//                                                  it, so this updates the app too)
//   node scripts/phone-release.mjs --apk           also a new APK, version +1
//   node scripts/phone-release.mjs --apk --notes "What changed" --version 1.2.0
//   add --dry to build and stage without deploying
//   add --ref <commit> to build another commit than HEAD
//   add --with website/index.html,website/nav-menu.js to ship those committed
//   site files in the same deploy
//
// It builds the committed HEAD from a clean export, never the working tree
// (other work sits uncommitted there). The site deploy is the live deployment
// byte for byte with only the phone files swapped in, so nothing else on the
// site moves. Afterwards it copies the build into the repo's website/app (and
// the APK feed into website/downloads/android) to be committed, so a later
// whole-site deploy never rolls the phone app back.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORK = path.join(REPO, ".claude", "phone-release");
const BUILD = path.join(WORK, "build");
const STAGE = path.join(WORK, "stage");
const SITE = "https://hormachuelos.com";
const KEYS = path.join(REPO, ".keys", "android");
/**
 * Site files that belong to the phone app and ship with it, from the same
 * commit: the headers (the camera is allowed on /app only, for QR pairing)
 * and the file that lets Android open hormachuelos.com/app links in the app.
 */
const SITE_FILES = ["website/vercel.json", "website/.well-known/assetlinks.json"];
// --with website/a.html,website/b.js: more committed site files to ship in the
// same deploy (say, a download menu that links the APK).
const withFiles = (process.argv.includes("--with") ? process.argv[process.argv.indexOf("--with") + 1] : "")
  .split(",")
  .map((file) => file.trim().replace(/\\/g, "/"))
  .filter(Boolean);
for (const file of withFiles) {
  if (!file.startsWith("website/") || file.includes("..")) {
    console.error(`\nStopped: --with takes files under website/, not ${file}`);
    process.exit(1);
  }
  if (!SITE_FILES.includes(file)) SITE_FILES.push(file);
}
const project = JSON.parse(fs.readFileSync(path.join(REPO, "website", ".vercel", "project.json"), "utf8"));

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const withApk = flag("--apk");
const dry = flag("--dry");
const sha1 = (bytes) => crypto.createHash("sha1").update(bytes).digest("hex");
const step = (text) => console.log(`\n== ${text}`);
const fail = (text) => {
  console.error(`\nStopped: ${text}`);
  process.exit(1);
};
const git = (...rest) => execFileSync("git", ["-C", REPO, ...rest], { encoding: "utf8" }).trim();
/** vercel is a .cmd on Windows, so it runs through the shell; every argument here is ours. */
const vercel = (rest, cwd = REPO) => {
  const run = spawnSync("vercel", rest, { cwd, shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) fail(`vercel ${rest[0]} failed:\n${run.stderr || run.stdout}`);
  return run.stdout;
};
const vercelApi = (route) => JSON.parse(vercel(["api", `"${route}${route.includes("?") ? "&" : "?"}teamId=${project.orgId}"`]));

function latestProduction() {
  const list = vercelApi(`/v6/deployments?projectId=${project.projectId}&target=production&limit=1`);
  return list.deployments?.[0] ?? null;
}

function liveFiles(id) {
  const out = [];
  (function walk(nodes, prefix) {
    for (const node of nodes) {
      const full = prefix ? `${prefix}/${node.name}` : node.name;
      if (node.type === "directory") walk(node.children ?? [], full);
      else if (node.type === "file") out.push({ path: full, uid: node.uid });
    }
  })(vercelApi(`/v6/deployments/${id}/files`), "");
  return out;
}

function copyTree(from, to, onFile) {
  for (const name of fs.readdirSync(from)) {
    const source = path.join(from, name);
    const target = path.join(to, name);
    if (fs.statSync(source).isDirectory()) copyTree(source, target, onFile);
    else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
      onFile?.(target);
    }
  }
}

// ── 1. a clean copy of HEAD ────────────────────────────────────────────────
const ref = option("--ref") ?? "HEAD";
const head = git("rev-parse", "--short", ref);
step(`Building commit ${head}`);
const dirty = ref === "HEAD" ? git("status", "--porcelain", "--", "mobile", "android-remote", "src/components") : "";
if (dirty) console.log(`Note: these uncommitted changes are NOT in this release:\n${dirty}`);
fs.rmSync(BUILD, { recursive: true, force: true });
fs.mkdirSync(BUILD, { recursive: true });
const tar = path.join(WORK, "head.tar");
git("archive", "--format=tar", "-o", tar, ref, "mobile", "src", "android-remote", ...SITE_FILES);
// Relative paths: Git's tar reads "S:\..." as a remote host.
execFileSync("tar", ["-xf", "head.tar", "-C", "build"], { cwd: WORK });
fs.rmSync(tar);

// ── 2. the phone page ──────────────────────────────────────────────────────
step("Building the phone page");
execFileSync(process.execPath, [path.join(REPO, "node_modules", "vite", "bin", "vite.js"), "build", "--config", "vite.config.ts", "--logLevel", "warn"], {
  cwd: path.join(BUILD, "mobile"),
  stdio: "inherit"
});
const builtApp = path.join(BUILD, "website", "app");
if (!fs.existsSync(path.join(builtApp, "index.html"))) fail("the phone page did not build.");

// ── 3. the APK ─────────────────────────────────────────────────────────────
const builtDownloads = path.join(BUILD, "website", "downloads", "android");
let release = null;
if (withApk) {
  step("Building the Android app");
  if (!fs.existsSync(path.join(KEYS, "keystore.properties"))) fail(`no signing key in ${KEYS}.`);
  let previous = null;
  try {
    const response = await fetch(`${SITE}/downloads/android/latest.json`, { cache: "no-store" });
    if (response.ok) previous = await response.json();
  } catch {}
  const versionCode = (previous?.versionCode ?? 0) + 1;
  const bumped = previous?.versionName ? previous.versionName.replace(/(\d+)$/, (n) => String(Number(n) + 1)) : "1.0.0";
  const versionName = option("--version") ?? bumped;
  copyTree(builtApp, path.join(BUILD, "android-remote", "app", "src", "main", "assets", "app"));
  const gradle = spawnSync(
    "cmd",
    ["/c", path.join(BUILD, "android-remote", "gradlew.bat"), "assembleRelease", `-PversionCode=${versionCode}`, `-PversionName=${versionName}`, `-PkeyDir=${KEYS}`, "--no-daemon", "--console=plain", "-q"],
    { cwd: path.join(BUILD, "android-remote"), stdio: "inherit" }
  );
  if (gradle.status !== 0) fail("the Android build failed.");
  const apk = path.join(BUILD, "android-remote", "app", "build", "outputs", "apk", "release", "app-release.apk");
  if (!fs.existsSync(apk)) fail("no signed APK came out (is the key readable?).");
  const bytes = fs.readFileSync(apk);
  const file = `HORMACHUELOS-Remote-${versionName}.apk`;
  fs.mkdirSync(builtDownloads, { recursive: true });
  fs.writeFileSync(path.join(builtDownloads, file), bytes);
  fs.writeFileSync(path.join(builtDownloads, "HORMACHUELOS-Remote.apk"), bytes);
  release = {
    versionCode,
    versionName,
    url: `/downloads/android/${file}`,
    notes: option("--notes") ?? "",
    size: bytes.length,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    commit: head,
    released: new Date().toISOString()
  };
  fs.writeFileSync(path.join(builtDownloads, "latest.json"), JSON.stringify(release, null, 2) + "\n");
  console.log(`APK ${versionName} (code ${versionCode}), ${(bytes.length / 1024).toFixed(0)} KB`);
}

// ── 4. the deploy folder: live, plus only the phone files ─────────────────
step("Staging the live site");
const before = latestProduction();
if (!before) fail("could not find the live deployment.");
const live = liveFiles(before.uid).filter((file) => file.path.startsWith("src/website/"));
const liveSet = new Set(live.map((file) => file.path.slice("src/".length)));
const stageSite = path.join(STAGE, "website");
fs.mkdirSync(stageSite, { recursive: true });
// What an earlier run left that is not live any more goes first.
(function prune(dir, rel) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const r = `${rel}/${name}`;
    if (fs.statSync(full).isDirectory()) prune(full, r);
    else if (!liveSet.has(r)) fs.rmSync(full);
  }
})(stageSite, "website");
let reused = 0;
let fetched = 0;
const missing = [];
for (const { path: full, uid } of live) {
  const rel = full.slice("src/website/".length);
  const target = path.join(stageSite, rel);
  if (fs.existsSync(target) && sha1(fs.readFileSync(target)) === uid) {
    reused++;
    continue;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const local = [path.join(REPO, "website", rel)];
  if (rel.startsWith("kit/motion-video/")) local.push(path.join(REPO, "src-tauri", "skills", "motion-video", rel.slice(17)));
  const match = local.find((candidate) => fs.existsSync(candidate) && sha1(fs.readFileSync(candidate)) === uid);
  if (match) {
    fs.copyFileSync(match, target);
    reused++;
    continue;
  }
  const address = `${SITE}/${rel.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "").split("/").map(encodeURIComponent).join("/")}`;
  const code = spawnSync("curl", ["-s", "--max-time", "900", "-o", target, "-w", "%{http_code}", address], { encoding: "utf8" }).stdout;
  if (code === "200" && sha1(fs.readFileSync(target)) === uid) fetched++;
  else {
    fs.rmSync(target, { force: true });
    missing.push(`${rel} (${code})`);
  }
}
const stillMissing = missing.filter((entry) => !SITE_FILES.some((file) => entry.startsWith(file.slice("website/".length))));
if (stillMissing.length) fail(`these live files could not be copied:\n${stillMissing.join("\n")}`);
console.log(`${live.length} live files (${reused} from disk, ${fetched} downloaded)`);
let swapped = 0;
copyTree(builtApp, path.join(stageSite, "app"), () => swapped++);
if (release) copyTree(builtDownloads, path.join(stageSite, "downloads", "android"), () => swapped++);
for (const file of SITE_FILES) {
  const target = path.join(STAGE, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(BUILD, file), target);
  swapped++;
}
fs.mkdirSync(path.join(STAGE, ".vercel"), { recursive: true });
fs.copyFileSync(path.join(REPO, "website", ".vercel", "project.json"), path.join(STAGE, ".vercel", "project.json"));
console.log(`${swapped} phone files swapped in`);

// ── 5. deploy and check ────────────────────────────────────────────────────
if (dry) {
  console.log(`\nDry run: nothing deployed. The deploy folder is ${STAGE}`);
  process.exit(0);
}
step("Deploying");
if (latestProduction()?.uid !== before.uid) fail("the site was deployed by someone else meanwhile - run again.");
vercel(["deploy", "--prod", "--yes"], STAGE);
fs.rmSync(path.join(STAGE, ".env.local"), { force: true });
const after = latestProduction();
if (!after || after.uid === before.uid) fail("the new deployment did not appear.");
const deployed = liveFiles(after.uid).filter((file) => file.path.startsWith("src/website/"));
const wrong = deployed.filter(({ path: full, uid }) => {
  const target = path.join(STAGE, full.slice("src/".length));
  return !fs.existsSync(target) || sha1(fs.readFileSync(target)) !== uid;
});
console.log(`${after.uid}: ${deployed.length - wrong.length} of ${deployed.length} files as staged`);
if (wrong.length) fail(`these differ from the stage:\n${wrong.map((file) => file.path).join("\n")}`);

// ── 6. the repo follows ────────────────────────────────────────────────────
const repoApp = path.join(REPO, "website", "app");
for (const tracked of git("ls-files", "website/app").split("\n").filter(Boolean)) fs.rmSync(path.join(REPO, tracked), { force: true });
copyTree(builtApp, repoApp);
if (release) copyTree(builtDownloads, path.join(REPO, "website", "downloads", "android"));
console.log(`\nLive. Commit website/app${release ? " and website/downloads/android" : ""} so the repo matches the site.`);
