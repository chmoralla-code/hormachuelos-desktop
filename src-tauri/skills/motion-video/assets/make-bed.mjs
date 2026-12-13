// make-bed.mjs - an original music bed, composed in code: drums, bass, chords
// and a riser, cut to the film's length. No samples and no licensed audio, so
// it can ship in any ad. Use it whenever the user gives no music of their own.
//
//   node make-bed.mjs --len 23 --out bed.wav
//   node make-bed.mjs --len 30 --mood hype --bpm 124 --key 2 --seed 7 --out bed.wav
//
// --mood    calm (soft pad, light beat) | drive (default, steady four-on-the-
//           floor) | hype (busier drums, brighter lead stabs)
// --bpm     tempo; default 100 calm, 112 drive, 124 hype
// --key     semitones up from A minor (0-11), so two videos need not match
// --seed    changes the hat pattern and stab rhythm while keeping the style
// The first bar is an intro (pad and riser), the last bar an outro (pad, no
// drums) - so the film's opening and its end card land on calm music. The bar
// grid is printed, for snapping cuts; detect-beats.mjs reads the file too.
import { writeFileSync } from "node:fs";

const opts = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) opts[argv[i].slice(2)] = argv[++i];
const LEN = Number(opts.len);
const OUT = opts.out ?? "bed.wav";
if (!Number.isFinite(LEN) || LEN <= 0) {
  console.error("usage: node make-bed.mjs --len S [--mood calm|drive|hype] [--bpm N] [--key 0-11] [--seed N] --out bed.wav");
  process.exit(1);
}
const MOOD = ["calm", "drive", "hype"].includes(opts.mood) ? opts.mood : "drive";
const BPM = Number(opts.bpm) || { calm: 100, drive: 112, hype: 124 }[MOOD];
const KEY = (((Number(opts.key) || 0) % 12) + 12) % 12;
let seed = Number(opts.seed) || 1;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

const RATE = 48000;
const N = Math.ceil(LEN * RATE);
const L = new Float32Array(N), R = new Float32Array(N);
const beat = 60 / BPM, bar = beat * 4;
const hz = (midi) => 440 * Math.pow(2, (midi + KEY - 69) / 12);

function add(fn, start, dur, gain = 1, pan = 0) {
  const s = Math.floor(start * RATE), n = Math.floor(dur * RATE);
  const gl = gain * (pan > 0 ? 1 - pan : 1), gr = gain * (pan < 0 ? 1 + pan : 1);
  for (let i = 0; i < n && s + i < N; i++) {
    if (s + i < 0) continue;
    const v = fn(i / RATE);
    L[s + i] += v * gl; R[s + i] += v * gr;
  }
}
const env = (t, a, d) => Math.min(t / a, 1) * Math.exp(-t / d);
const kick = (t) => Math.sin(2 * Math.PI * (50 * t + (110 / 28) * (1 - Math.exp(-t * 28)))) * Math.exp(-t * 9);
let noiseState = 0;
const noise = () => ((noiseState = (noiseState * 1103515245 + 12345) >>> 0) / 2147483648 - 1);
const hat = (d) => { let prev = 0; return (t) => { const x = noise(); const y = x - prev; prev = x; return y * env(t, 0.001, d); }; };
const snare = (t) => noise() * env(t, 0.001, 0.08) * 0.8 + Math.sin(2 * Math.PI * 190 * t) * env(t, 0.001, 0.05) * 0.6;
const saw = (f, a, d) => (t) => {
  let s = 0;
  for (let h = 1; h <= 7; h++) s += Math.sin(2 * Math.PI * f * h * t) / h;
  return s * Math.min(t / a, 1) * Math.exp(-t / d);
};
const sine = (f, a, d) => (t) => Math.sin(2 * Math.PI * f * t) * Math.min(t / a, 1) * Math.exp(-t / d);

// i - VI - III - VII in the minor key: Am F C G at --key 0.
const CHORDS = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]];
const ROOTS = [45, 41, 36, 43];
const bars = Math.max(1, Math.ceil(LEN / bar));
const drumGain = { calm: 0.55, drive: 0.9, hype: 1 }[MOOD];
const hatPattern = Array.from({ length: 8 }, () => rand() < (MOOD === "hype" ? 0.85 : 0.55));
const stabPattern = Array.from({ length: 8 }, () => rand() < 0.35);

for (let b = 0; b < bars; b++) {
  const t0 = b * bar;
  const intro = b === 0 && bars > 2, outro = b === bars - 1 && bars > 2;
  const chord = CHORDS[b % 4];
  for (const m of chord) add(saw(hz(m), 0.4, 2.5), t0, bar, 0.045, ((m % 3) - 1) * 0.4);   // pad
  if (intro || outro) continue;
  for (let q = 0; q < 4; q++) {
    const tb = t0 + q * beat;
    add(kick, tb, 0.35, 0.9 * drumGain);
    add(sine(hz(ROOTS[b % 4]), 0.005, 0.25), tb + beat / 2, beat * 0.9, 0.5);                  // offbeat bass
    if (q === 1 || q === 3) add(snare, tb, 0.25, 0.22 * drumGain);
    for (let e = 0; e < 2; e++) {
      if (hatPattern[q * 2 + e]) add(hat(0.02), tb + e * beat / 2, 0.05, 0.07 * drumGain, e ? 0.3 : -0.3);
    }
    if (MOOD !== "calm") {
      for (let e = 0; e < 2; e++) {
        if (stabPattern[q * 2 + e]) add(saw(hz(chord[2] + 12), 0.005, 0.12), tb + e * beat / 2, 0.2, MOOD === "hype" ? 0.05 : 0.03, 0.2);
      }
    }
  }
}
// A riser across the intro bar sweeps the film in.
if (bars > 2) add((t) => noise() * Math.pow(t / bar, 2) * 0.08, 0, bar, 1);

// Glue, fade, normalise.
let peak = 0;
for (let i = 0; i < N; i++) { L[i] = Math.tanh(L[i] * 1.2); R[i] = Math.tanh(R[i] * 1.2); }
const fade = Math.min(Math.floor(1.5 * RATE), Math.floor(N / 4));
for (let i = 0; i < fade; i++) { const g = i / fade, j = N - 1 - i; L[j] *= g; R[j] *= g; }
for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
const gain = peak > 0 ? 0.89 / peak : 1;

const pcm = Buffer.alloc(N * 4);
for (let i = 0; i < N; i++) {
  pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * gain)) * 32767), i * 4);
  pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * gain)) * 32767), i * 4 + 2);
}
const header = Buffer.alloc(44);
header.write("RIFF", 0); header.writeUInt32LE(36 + pcm.length, 4); header.write("WAVE", 8);
header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22);
header.writeUInt32LE(RATE, 24); header.writeUInt32LE(RATE * 4, 28); header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34);
header.write("data", 36); header.writeUInt32LE(pcm.length, 40);
writeFileSync(OUT, Buffer.concat([header, pcm]));
const grid = Array.from({ length: bars }, (_, b) => +(b * bar).toFixed(3));
console.log(`wrote ${OUT}: ${LEN}s ${MOOD} ${BPM} BPM, stereo 48 kHz, original (no samples)`);
console.log(`bar starts (s): ${grid.join(", ")}  - beat every ${beat.toFixed(3)}s; intro bar 0, outro the last bar`);
