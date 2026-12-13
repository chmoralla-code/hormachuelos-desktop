# Game audio - procedural sound, no files

Sound is the cheapest quality multiplier there is, and it needs zero assets:
an oscillator, a noise buffer and a gain envelope cover a whole game's SFX.
The rules that matter are the browser's, not the maths'.

## The one context, unlocked once

```js
const ac = new (window.AudioContext || window.webkitAudioContext)();
const master = ac.createGain();
master.gain.value = 0.7;
master.connect(ac.destination);
let muted = false;
const setMute = (m) => { muted = m; master.gain.value = m ? 0 : 0.7; };

// Browsers block audio until a user gesture - resume, never create again.
addEventListener("pointerdown", () => ac.resume(), { once: true });
addEventListener("keydown", () => ac.resume(), { once: true });
```

## Two primitives, every sound

```js
function tone(freq, dur, { type = "sine", vol = 0.2, slide = 0, delay = 0 } = {}) {
  const t0 = ac.currentTime + delay;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t0 + dur);
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);   // decay envelope
  o.connect(g).connect(master);
  o.start(t0); o.stop(t0 + dur + 0.02);
}

let noiseBuf = null;
function noise(dur, { vol = 0.3, from = 3000, to = 100, delay = 0 } = {}) {
  noiseBuf ??= (() => {                    // one shared second of white noise
    const b = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return b;
  })();
  const t0 = ac.currentTime + delay;
  const src = ac.createBufferSource(); src.buffer = noiseBuf;
  const f = ac.createBiquadFilter(); f.type = "lowpass";
  f.frequency.setValueAtTime(from, t0);
  f.frequency.exponentialRampToValueAtTime(Math.max(40, to), t0 + dur);
  const g = ac.createGain();
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t0); src.stop(t0 + dur + 0.02);
}
```

A sound is shape + sweep + envelope: a tone sliding up reads as "go", down
as "stop/hit"; noise through a falling lowpass reads as impact. Small
random detune each play (`freq * (0.9 + Math.random() * 0.2)`) stops the
machine-gun effect when the same sound repeats.

## The SFX table

```js
const sfx = {
  jump:   () => tone(220, 0.18, { type: "square", slide: 660, vol: 0.14 }),
  land:   () => noise(0.08, { vol: 0.12, from: 800 }),
  step:   () => noise(0.05, { vol: 0.06, from: 1200, to: 200 }),
  coin:   () => { tone(988, 0.07, { vol: 0.13 }); tone(1319, 0.25, { vol: 0.13, delay: 0.07 }); },
  hit:    () => { noise(0.12, { vol: 0.22, from: 2500, to: 200 }); tone(160, 0.12, { type: "triangle", slide: 60, vol: 0.18 }); },
  hurt:   () => tone(330, 0.25, { type: "sawtooth", slide: 90, vol: 0.16 }),
  shoot:  () => tone(880, 0.09, { type: "square", slide: 160, vol: 0.1 }),
  boom:   () => { noise(0.5, { vol: 0.3, from: 4000, to: 60 }); tone(80, 0.4, { slide: 30, vol: 0.2 }); },
  power:  () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.12, { vol: 0.11, delay: i * 0.07 })),
  ui:     () => tone(660, 0.05, { type: "triangle", vol: 0.08 }),
  denied: () => tone(140, 0.15, { type: "square", vol: 0.1 }),
};
```

## Music - a tiny step sequencer

Notes scheduled ahead on the audio clock (setTimeout drifts, this does not):

```js
const BPM = 112, STEP = 60 / BPM / 4;                     // sixteenths
const bassline = [55, 0, 55, 0, 65.4, 0, 55, 0, 49, 0, 49, 0, 73.4, 0, 65.4, 0];
let step = 0, nextNote = ac.currentTime, musicOn = true;
function musicClock() {                                    // call every frame
  while (musicOn && nextNote < ac.currentTime + 0.12) {
    const f = bassline[step % bassline.length];
    if (f) tone(f, STEP * 0.9, { type: "triangle", vol: 0.09, delay: nextNote - ac.currentTime });
    nextNote += STEP; step++;
  }
}
```

Adaptive on a budget: keep two layers - the bassline always on, and a busier
second pattern (lead, or a `noise` hat on every other step) gated by an
`intensity` flag the game flips when combat starts. Crossfade by raising
that layer's `vol`, never by restarting.

For a 3D scene the poor-man's positional audio is distance scaling:
`vol *= THREE.MathUtils.clamp(1 - dist / 24, 0, 1)` against the camera -
or `THREE.PositionalAudio` when you have real buffer files.

## The discipline

- Every action answers: move (subtle), jump, land, collect, hit, hurt, die,
  click. A silent action reads as broken before it reads as quiet.
- SFX short (0.05-0.5 s), music under the SFX (`vol` ~0.09 vs 0.15+),
  master ~0.7 so nothing clips when sounds stack.
- Cap repeats: one footstep per interval, one hit per frame - 20 coins in
  one frame is noise, literally.
- A mute toggle in the HUD. Some players' first input is looking for it.

## Before you say it is done

Click before audio unlocks (no crash, first gesture starts sound); fire ten
of the same event fast (no clipping, no machine gun); the music survives a
restarted game exactly once - not twice, not stopped; mute works; and no
console `AudioContext` warnings.
