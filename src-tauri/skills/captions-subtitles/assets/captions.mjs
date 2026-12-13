// captions.mjs - word timings (SRT from ffmpeg's whisper filter with
// max_len=1) to captions: a clean SRT file and a styled ASS file with
// short-form "pop" captions - a few words at a time, the spoken word
// highlighted.
//
//   node captions.mjs words.srt [options]
//     --out NAME        output base name (default: captions) -> NAME.srt, NAME.ass
//     --size WxH        video size (default 1080x1920)
//     --words N         most words on screen at once (default 3)
//     --font NAME       font (default "Arial Black")
//     --color HEX       text color (default FFFFFF)
//     --highlight HEX   spoken-word color (default FFE135)
//     --upper           UPPERCASE text
//     --pos low|mid     low = lower third above the app buttons (default), mid = centre
//     --line N          most characters per line in the plain SRT (default 42)
//
// No dependencies; Node 18+.
import fs from "node:fs";

const args = process.argv.slice(2);
const input = args[0] && !args[0].startsWith("--") ? args[0] : null;
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
if (!input) {
  console.error("usage: node captions.mjs words.srt [--out captions] [--size 1080x1920] [--words 3] [--upper]");
  process.exit(1);
}
const out = opt("out", "captions");
const [W, H] = opt("size", "1080x1920").split("x").map(Number);
const maxWords = Number(opt("words", 3));
const font = opt("font", "Arial Black");
const upper = args.includes("--upper");
const pos = opt("pos", "low");
const lineChars = Number(opt("line", 42));
const bgr = (hex) => { const h = hex.replace("#", ""); return `&H00${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}&`; };
const color = bgr(opt("color", "FFFFFF"));
const highlight = bgr(opt("highlight", "FFE135"));

// ---- read word timings ----
const toSec = (t) => { const [h, m, s] = t.replace(",", ".").split(":"); return +h * 3600 + +m * 60 + +s; };
const blocks = fs.readFileSync(input, "utf8").replace(/\r/g, "").split(/\n\n+/);
const raw = [];
for (const block of blocks) {
  const lines = block.trim().split("\n");
  const timing = lines.find((l) => l.includes("-->"));
  if (!timing) continue;
  const [a, b] = timing.split("-->").map((s) => toSec(s.trim()));
  const text = lines.slice(lines.indexOf(timing) + 1).join(" ").trim();
  if (text) raw.push({ start: a, end: b, text });
}
// glue punctuation-only tokens and word pieces (whisper splits "don't" etc.) onto the word before
const words = [];
for (const w of raw) {
  const prev = words[words.length - 1];
  const piece = /^[.,!?;:%)'"’]/.test(w.text) || (prev && /^['’-]/.test(w.text));
  if (prev && piece) { prev.text += w.text; prev.end = w.end; } else words.push({ ...w });
}
if (!words.length) { console.error("no words found in " + input); process.exit(1); }

// ---- group: up to N words, break on sentence ends and pauses ----
const groups = [];
let current = [];
for (let i = 0; i < words.length; i++) {
  const w = words[i];
  current.push(w);
  const next = words[i + 1];
  const pause = next ? next.start - w.end : 0;
  // a sentence's last word joins the group before it instead of standing alone
  const orphanNext = next && /[.!?]$/.test(next.text) && !/[.!?,]$/.test(w.text) && next.start - w.end < 0.3 && current.length <= maxWords;
  if ((current.length >= maxWords && !orphanNext) || current.length > maxWords || /[.!?]$/.test(w.text) || (/,$/.test(w.text) && current.length > 1) || pause > 0.6 || !next) {
    groups.push(current);
    current = [];
  }
}

// ---- ASS ----
const ts = (s) => {
  s = Math.max(0, s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = (s % 60).toFixed(2).padStart(5, "0");
  return `${h}:${String(m).padStart(2, "0")}:${sec}`;
};
const fontSize = Math.round(Math.min(W, H) * 0.075);
const marginV = pos === "mid" ? Math.round(H * 0.42) : Math.round(H * 0.24); // clear of TikTok/Reels buttons and caption bar
const esc = (t) => (upper ? t.toUpperCase() : t).replace(/[{}]/g, "");
let ass = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Pop,${font},${fontSize},${color},${color},&H00000000&,&H64000000&,1,0,0,0,100,100,0,0,1,${Math.round(fontSize * 0.09)},${Math.round(fontSize * 0.05)},2,${Math.round(W * 0.08)},${Math.round(W * 0.08)},${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
groups.forEach((group, g) => {
  const groupEnd = Math.max(group[group.length - 1].end, groups[g + 1] ? Math.min(groups[g + 1][0].start, group[group.length - 1].end + 0.4) : group[group.length - 1].end + 0.4);
  group.forEach((w, i) => {
    const start = w.start;
    const end = i < group.length - 1 ? group[i + 1].start : groupEnd;
    const pop = i === 0 ? "{\\fscx85\\fscy85\\t(0,90,\\fscx100\\fscy100)}" : "";
    const text = group.map((x, j) => (j === i ? `{\\c${highlight}}${esc(x.text)}{\\c${color}}` : esc(x.text))).join(" ");
    ass += `Dialogue: 0,${ts(start)},${ts(end)},Pop,,0,0,0,,${pop}${text}\n`;
  });
});
fs.writeFileSync(`${out}.ass`, ass);

// ---- plain SRT: sentence-sized lines for players and uploads ----
const srtTime = (s) => ts(s).replace(/^(\d):/, "0$1:").replace(".", ",") + "0";
const lines = [];
let line = [];
for (let i = 0; i < words.length; i++) {
  const w = words[i];
  const text = [...line, w].map((x) => x.text).join(" ");
  if (line.length && text.length > lineChars) { lines.push(line); line = []; }
  line.push(w);
  if (/[.!?]$/.test(w.text) || i === words.length - 1) { lines.push(line); line = []; }
}
const srt = lines.filter((l) => l.length).map((l, i) =>
  `${i + 1}\n${srtTime(l[0].start)} --> ${srtTime(l[l.length - 1].end)}\n${l.map((x) => x.text).join(" ")}\n`).join("\n");
fs.writeFileSync(`${out}.srt`, srt);
console.log(`${words.length} words -> ${groups.length} caption groups: ${out}.ass, ${out}.srt (${W}x${H})`);
