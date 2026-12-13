// capture-desktop.mjs - the desktop twin of capture-site.mjs: a picture of a
// program's window and crops of its panels, found by the program's own words
// through Windows UI Automation, never by guessed pixels.
//
//   node capture-desktop.mjs --window "Hormachuelos" --run video/run-<id> --name main
//   node capture-desktop.mjs --window "Hormachuelos" --run video/run-<id> --name settings --click "Settings" --find "Model"
//
// Bring the window up first with desktop_focus (maximize: true) - this tool
// reads and films the window, it never finds, raises or moves one. It refuses a
// window that is minimized or covered, because the picture would show whatever
// is on top of it.
//
//   --window text   part of the window's title
//   --click words   click the control showing those words first (repeats, in order)
//   --find words    crop the panel that holds those words (repeats)
//   --inventory f   also crop each feature's label found in the window
//
// Writes <run>/shots/<name>.png (the window), <name>-<words>.png per crop,
// <name>.words.json (every name in the window, for the next --find) and the
// same shots/manifest.json as capture-site.mjs. Windows only. A program run as
// administrator cannot be read by one that is not - say so and ask.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The panel around a control: climb while the parent is still clearly smaller
// than the window, stop at the first pane, group or list that is a real block.
export function panelAround(nodes, node, win) {
  // A row of a list or a card-like button is the card: stop there, as capture-apk does.
  const isCard = (n) => /^(ListItem|DataItem|TreeItem|Button|Hyperlink)$/.test(n.type) && n.box.h >= win.h * 0.06 && n.box.w >= win.w * 0.2;
  let pick = node;
  for (let i = isCard(node) ? -1 : node.parent; i >= 0; i = nodes[i].parent) {
    const p = nodes[i];
    if (p.box.w * p.box.h > win.w * win.h * 0.55 || p.box.w <= 0) break;
    pick = p;
    if (isCard(p)) break;
    if (/Pane|Group|List|DataGrid|Table|Tab|Document|Custom/.test(p.type) && p.box.w >= win.w * 0.2 && p.box.h >= win.h * 0.15) break;
  }
  const box = { x: pick.box.x - win.x, y: pick.box.y - win.y, w: pick.box.w, h: pick.box.h };
  if (box.h < win.h * 0.08) {
    // A lone label: a band of the window around it.
    const grow = Math.round(win.h * 0.06);
    box.y = Math.max(0, box.y - grow);
    box.h = Math.min(win.h - box.y, box.h + grow * 2);
    box.x = 0; box.w = win.w;
  }
  // A panel that runs past the window is cut: say so, so it gets scrolled into view.
  // UI Automation reports only the visible part, so ending on the window's bottom
  // or right edge counts as cut too (a lone label band is never flagged).
  const clipped = box.h >= win.h * 0.08 && (box.y + box.h >= win.h - 2 || box.x + box.w >= win.w - 2 || box.y < -2 || box.x < -2);
  box.x = Math.max(0, Math.round(box.x)); box.y = Math.max(0, Math.round(box.y));
  box.w = Math.round(Math.min(win.w - box.x, box.w)); box.h = Math.round(Math.min(win.h - box.y, box.h));
  if (clipped) Object.defineProperty(box, "clipped", { value: true, enumerable: false });
  return box;
}

// The control showing a phrase: on screen, inside the window, exact name first,
// then the shortest name that holds it.
export function findControl(nodes, phrase, win = null, { exact = false } = {}) {
  const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const want = norm(phrase);
  const inside = (n) => !win || (n.box.x + n.box.w / 2 >= win.x && n.box.x + n.box.w / 2 <= win.x + win.w && n.box.y + n.box.h / 2 >= win.y && n.box.y + n.box.h / 2 <= win.y + win.h);
  const shown = nodes.filter((n) => !n.off && n.box.w > 0 && n.box.h > 0 && norm(n.name) && n.parent >= 0 && inside(n));
  const bare = (s) => norm(s).replace(/\s*\([^)]*\)$/, "");
  const same = shown.find((n) => norm(n.name) === want) ?? shown.find((n) => bare(n.name) === want);
  // A click must hit the control the words name, never a neighbour that merely contains them.
  if (exact) return same ?? null;
  return same
    ?? shown.filter((n) => norm(n.name).includes(want)).sort((a, b) => a.name.length - b.name.length)[0]
    ?? null;
}

// One PowerShell pass: the window's UI Automation tree (names, types, boxes in
// physical pixels), and optionally a picture of its rectangle. DPI-aware, so
// the boxes and the picture share one pixel space.
const PS = String.raw`
param([string]$Title, [string]$Png, [int]$ClickX = -1, [int]$ClickY = -1)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class W {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
}
"@
[W]::SetProcessDPIAware() | Out-Null
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
$root = [Windows.Automation.AutomationElement]::RootElement
$wins = $root.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)
$win = $null
foreach ($w in $wins) { if ($w.Current.Name -like "*$Title*" -and -not $w.Current.IsOffscreen) { $win = $w; break } }
if (-not $win) { Write-Output (@{ error = "no visible window titled like '$Title' - bring it up with desktop_focus first" } | ConvertTo-Json -Compress); exit 0 }
$h = [IntPtr]$win.Current.NativeWindowHandle
if ([W]::IsIconic($h)) { Write-Output (@{ error = "the window is minimized - desktop_focus with maximize: true first" } | ConvertTo-Json -Compress); exit 0 }
$b0 = $win.Current.BoundingRectangle
# The visible frame, without the invisible resize border around it.
$fr = New-Object W+RECT
if ([W]::DwmGetWindowAttribute($h, 9, [ref]$fr, 16) -eq 0) { $r = New-Object System.Windows.Rect $fr.L, $fr.T, ($fr.R - $fr.L), ($fr.B - $fr.T) } else { $r = $b0 }
# A maximized window overhangs its monitor by a few pixels: keep the part on the monitor.
$scr = [System.Windows.Forms.Screen]::FromHandle($h).Bounds
$x0 = [Math]::Max($r.X, $scr.X); $y0 = [Math]::Max($r.Y, $scr.Y)
$x1 = [Math]::Min($r.X + $r.Width, $scr.X + $scr.Width); $y1 = [Math]::Min($r.Y + $r.Height, $scr.Y + $scr.Height)
$r = New-Object System.Windows.Rect $x0, $y0, ($x1 - $x0), ($y1 - $y0)
if ($ClickX -ge 0) {
  # Click only a point this window owns right now - never whatever lies on top or behind.
  $p = New-Object W+POINT; $p.X = $ClickX; $p.Y = $ClickY
  if ([W]::GetAncestor([W]::WindowFromPoint($p), 2) -ne $h) { Write-Output (@{ error = "the control is not on the window's visible surface (another window covers it, or it is hidden) - nothing was clicked" } | ConvertTo-Json -Compress); exit 0 }
  [W]::SetCursorPos($ClickX, $ClickY) | Out-Null; Start-Sleep -Milliseconds 120
  [W]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [W]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  Write-Output (@{ clicked = $true } | ConvertTo-Json -Compress); exit 0
}
# Covered? Sample the middle and the corners: each must belong to this window.
$covered = $false
foreach ($pt in @(@(0.5,0.5),@(0.15,0.2),@(0.85,0.2),@(0.15,0.85),@(0.85,0.85))) {
  $p = New-Object W+POINT; $p.X = [int]($r.X + $r.Width * $pt[0]); $p.Y = [int]($r.Y + $r.Height * $pt[1])
  if ([W]::GetAncestor([W]::WindowFromPoint($p), 2) -ne $h) { $covered = $true }
}
$nodes = New-Object System.Collections.ArrayList
$walker = [Windows.Automation.TreeWalker]::RawViewWalker
function Walk($el, $parent, $depth) {
  if ($nodes.Count -ge 4000 -or $depth -gt 40) { return }
  $c = $el.Current; $b = $c.BoundingRectangle
  $i = $nodes.Add(@{ name = $c.Name; off = $c.IsOffscreen; type = ($c.ControlType.ProgrammaticName -replace 'ControlType\.', ''); parent = $parent;
    box = @{ x = [int]$(if ($b.IsEmpty) { 0 } else { $b.X }); y = [int]$(if ($b.IsEmpty) { 0 } else { $b.Y }); w = [int]$(if ($b.IsEmpty) { 0 } else { $b.Width }); h = [int]$(if ($b.IsEmpty) { 0 } else { $b.Height }) } })
  $child = $walker.GetFirstChild($el)
  while ($child -ne $null) { Walk $child $i ($depth + 1); $child = $walker.GetNextSibling($child) }
}
Walk $win -1 0
if ($Png) {
  Start-Sleep -Milliseconds 400
  $bmp = New-Object System.Drawing.Bitmap ([int]$r.Width), ([int]$r.Height)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen([int]$r.X, [int]$r.Y, 0, 0, $bmp.Size)
  $bmp.Save($Png, [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose()
}
Write-Output (@{ title = $win.Current.Name; covered = $covered; win = @{ x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height }; nodes = $nodes } | ConvertTo-Json -Depth 6 -Compress)
`;

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "window";

const isMain = (() => { try { return fileURLToPath(import.meta.url) === path.resolve(process.argv[1] ?? ""); } catch { return false; } })();
if (isMain) {
  const die = (message) => { console.error(message); process.exit(1); };
  if (process.platform !== "win32") die("capture-desktop.mjs reads Windows UI Automation - on macOS or Linux, film the take (recipe-desktop.md)");
  const argv = process.argv.slice(2);
  const opts = { find: [], click: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) die(`unexpected argument ${arg}`);
    const key = arg.slice(2);
    const value = argv[++i];
    if (key === "find" || key === "click") opts[key].push(value);
    else opts[key] = value;
  }
  if (!opts.window || !opts.run || !opts.name) die("usage: node capture-desktop.mjs --window <title> --run video/run-<id> --name <screen> [--click words ...] [--find words ...] [--inventory f]");
  if (!existsSync(opts.run)) die(`the run folder does not exist: ${opts.run}`);
  const shotsDir = path.join(opts.run, "shots");
  mkdirSync(shotsDir, { recursive: true });
  const script = path.join(shotsDir, ".uia.ps1");
  writeFileSync(script, PS);
  const read = (png = "", click = null) => {
    const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-Title", opts.window, "-Png", png];
    if (click) args.push("-ClickX", String(click[0]), "-ClickY", String(click[1]));
    const run = spawnSync("powershell", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    const line = (run.stdout ?? "").trim().split(/\r?\n/).pop();
    let out;
    try { out = JSON.parse(line); } catch { die(`UI Automation gave no answer: ${(run.stderr || run.stdout || "").trim().slice(0, 400)}`); }
    if (out.error) die(out.error);
    return out;
  };
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

  for (const words of opts.click) {
    const tree = read();
    const node = findControl(tree.nodes, words, tree.win, { exact: true });
    if (!node) die(`no control in "${tree.title}" is named exactly "${words}" - capture first (no --click) and read <name>.words.json for the words that are there`);
    read("", [Math.round(node.box.x + node.box.w / 2), Math.round(node.box.y + node.box.h / 2)]);
    console.log(`  clicked "${node.name}"`);
    sleep(1200);
  }

  const base = slug(opts.name);
  const full = path.resolve(shotsDir, `${base}.png`);
  const tree = read(full);
  if (tree.covered) die(`"${tree.title}" is covered by another window - desktop_focus it (maximize: true) so the picture is the program, then capture again`);
  const { win, nodes } = tree;
  if (!nodes.some((n) => n.parent >= 0 && n.name)) die(`"${tree.title}" shows no readable controls - if it runs as administrator, this tool cannot read it; ask the user`);
  const manifestFile = path.join(shotsDir, "manifest.json");
  const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : { items: [], missing: [] };
  manifest.missing ??= [];
  const capturedAt = new Date().toISOString();
  const record = (name, file, extra) => {
    const sha1 = createHash("sha1").update(readFileSync(file)).digest("hex");
    manifest.items = manifest.items.filter((item) => item.name !== name).concat({ name, file: path.relative(opts.run, file).replace(/\\/g, "/"), title: tree.title, capturedAt, sha1, ...extra });
    console.log(`  ${path.relative(opts.run, file)}  ${extra.size.join("x")}${extra.text ? `  "${extra.text}"` : ""}`);
  };
  record(base, full, { kind: "window", size: [win.w, win.h] });

  const targets = opts.find.map((text) => ({ text }));
  if (opts.inventory) {
    const inventory = JSON.parse(readFileSync(opts.inventory, "utf8"));
    for (const f of inventory.features ?? []) if (f.label || f.name) targets.push({ text: f.label ?? f.name, feature: f.id, quiet: true });
  }
  for (const target of targets) {
    const node = findControl(nodes, target.text, win);
    if (!node) {
      if (!target.quiet) { manifest.missing.push({ text: target.text, screen: base }); console.log(`  missing: "${target.text}" is not in this window`); }
      continue;
    }
    const box = panelAround(nodes, node, win);
    const file = path.resolve(shotsDir, `${base}-${slug(target.text)}.png`);
    const crop = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", full, "-vf", `crop=${box.w}:${box.h}:${box.x}:${box.y}`, file]);
    if (crop.status !== 0) { console.log(`  could not crop "${target.text}"`); continue; }
    record(`${base}-${slug(target.text)}`, file, { kind: "crop", feature: target.feature, text: node.name, size: [box.w, box.h], ...(box.clipped ? { clipped: true } : {}) });
    if (box.clipped) console.log(`    "${target.text}" reaches the window edge - this crop may be cut. Scroll it into view (or --click its section) and capture again`);
  }
  const words = [...new Set(nodes.map((n) => n.name).filter((s) => s && s.length >= 3 && s.length <= 200))];
  writeFileSync(path.join(shotsDir, `${base}.words.json`), JSON.stringify(words, null, 1));
  writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  console.log(`capture-desktop: "${tree.title}" ${win.w}x${win.h} - ${words.length} names listed in shots/${base}.words.json`);
}
