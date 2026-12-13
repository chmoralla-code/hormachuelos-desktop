// The video steps' prompt: what the user's words and answers turn into.
//   node --test src/components/video-choices.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { asksForVideo, DETAILS_HEADING, improveVideoPrompt, isAudioFile, isMediaFile, isReadFirst, readFirstPrompt, trackFits, VIDEO_READ_FIRST, VIDEO_TRACKS, videoDefaults, withoutReadFirst } from "./video-choices.ts";

test("defaults read the words", () => {
  const c = videoDefaults("make a 15s vertical promo with no music");
  assert.equal(c.seconds, 15);
  assert.equal(c.shape, "vertical");
  assert.equal(c.music, false);
  const w = videoDefaults("make a promo for https://example.com please");
  assert.equal(w.source, "website");
  assert.equal(w.link, "https://example.com");
});

test("choices win over words", () => {
  const p = improveVideoPrompt("make a 15s promo", { seconds: 60, shape: "square" });
  assert.match(p, /- Length: 60s\. Shape: square 1080x1080\./);
});

test("bad seconds fall back", () => {
  assert.match(improveVideoPrompt("make a promo", { seconds: 0 }), /- Length: 30s\./);
  assert.match(improveVideoPrompt("make a promo", { seconds: 999 }), /- Length: 30s\./);
});

test("features, ending, source", () => {
  const p = improveVideoPrompt("make a promo", { features: "dark mode, export", ending: "Download free", source: "android" });
  assert.match(p, /- Show these features, in this order: dark mode, export\./);
  assert.match(p, /- End on these words: "Download free"\./);
  assert.match(p, /capture-apk/);
  assert.doesNotMatch(improveVideoPrompt("make a promo", { source: "website", link: "" }), /Film the website/);
});

test("own words first; no choices still works", () => {
  const p = improveVideoPrompt("  Make a promo  ");
  assert.ok(p.startsWith("Make a promo\n\n" + DETAILS_HEADING));
  assert.match(p, /- Length: 30s\. Shape: vertical 1080x1920\./);
});

test("each film gets its own run folder, so a second chat's brief cannot change its music", () => {
  assert.match(improveVideoPrompt("make a promo", {}, "abc123"), /- Run folder: \$run = video\/run-abc123, new for this film\./);
  const a = improveVideoPrompt("make a promo").match(/video\/run-(\w+)/)[1];
  const b = improveVideoPrompt("make a promo", {}, "other").match(/video\/run-(\w+)/)[1];
  assert.notEqual(a, b);
});

test("asksForVideo", () => {
  assert.equal(asksForVideo("make a 30s promo for my app"), true);
  assert.equal(asksForVideo("can you create a tiktok ad"), true);
  assert.equal(asksForVideo("what video formats do you support?"), false);
});

test("asksForVideo leaves code about video alone", () => {
  assert.equal(asksForVideo("make the video autoplay muted"), false);
  assert.equal(asksForVideo("I need the video player to loop"), false);
  assert.equal(asksForVideo("create a react component that plays a video"), false);
  assert.equal(asksForVideo("add a hero video to the landing page and make it look good"), false);
  assert.equal(asksForVideo("what video should I make?"), false);
  assert.equal(asksForVideo("I want a short demo video of the app"), true);
  assert.equal(asksForVideo("can you make a promo video for my landing page?"), true);
});

test("asksForVideo leaves AI clips, page tweaks and lookups alone", () => {
  // The generate_video tool's clips, not the kit's film: saved chats of 2026-11-10 opened the film's steps for these.
  assert.equal(asksForVideo("generate a video 6secs and transform this to spiderman"), false);
  assert.equal(asksForVideo("generate video of sea with high waves"), false);
  assert.equal(asksForVideo("make a 6 second video from this photo and transform it to spiderman"), false);
  assert.equal(asksForVideo("make a 6 second video of waves on a beach at sunset"), false);
  // A tweak to a page that has a video on it.
  assert.equal(asksForVideo("can you make it more smoother. apply all frames of the video"), false);
  assert.equal(asksForVideo("can you just replace it with the real video and make it dissappear slowly fading when scrolling down"), false);
  assert.equal(asksForVideo("make a product video section for the landing page"), false);
  // Words that only sound like a film.
  assert.equal(asksForVideo("create a commercial license page"), false);
  assert.equal(asksForVideo("I want a promo code field at checkout"), false);
  assert.equal(asksForVideo("make a landing page with a promo section"), false);
  assert.equal(asksForVideo("I need a tiktok login button"), false);
  assert.equal(asksForVideo("make a promotional banner for the shop"), false);
  // Talk about motion videos, not an order for one.
  assert.equal(asksForVideo("https://github.com/nexu-io/open-design can you describe this github repo and tell me how they manage to create like this motion videos"), false);
  assert.equal(asksForVideo("can you provide here list directories of all motion videos i made"), false);
  assert.equal(asksForVideo("I need to see the promo video"), false);
  assert.equal(asksForVideo("is it possible to make a motion video with this app?"), false);
});

test("asksForVideo still opens for each way the film was asked for", () => {
  for (const ask of [
    "create motion video",
    "create another motion video",
    "create motion video on the website",
    "create me motion video on this website",
    "can you make motion video on my website showcasing the features and smm services",
    "can you make video ads motion of this website... like do walkthrough of the website realtime",
    "can you create motion video ads on my apk. record the apk and use it realtime",
    "can you create video ads on my apk",
    "create a fresh video motion that is cooler than that",
    "CREATE FRESH KINETIC MOTION VIDEO OF THIS WEBSITE",
    "can you remake the motion video and make it cooler.",
    "remake the motion video but make it cooler",
    "can you make a cool motion video of this game with music effects when clicking, typing, playing, transition etc.",
    "Make a brand-new 26-second vertical promo video (1080x1920) for PinoyBoosting",
    "Make a 12-second 16:9 kinetic promo video of this website",
    "Make a 6-second 1080x1920 motion video: a logo reveal for this website",
    "make a motion video that sells SPLIT WINDOWS - film the real app running on this PC",
    "make me a 15 second ad video",
    "I want to make a promo video for my app",
    "make a trailer for my game",
    "make a promo for my app"
  ]) {
    assert.equal(asksForVideo(ask), true, ask);
  }
});

test("the user's own music file", () => {
  const p = improveVideoPrompt("make a promo", { musicFile: "C:\\Music\\song.mp3" });
  assert.match(p, /- Music: the user's own track, "C:\\Music\\song\.mp3"/);
  assert.ok(p.includes('--music "C:\\Music\\song.mp3"'));
  // "Copy as path" wraps it in quotes; they must not double up.
  assert.doesNotMatch(improveVideoPrompt("make a promo", { musicFile: '"C:\\a b\\x.mp3"' }), /""/);
  const off = improveVideoPrompt("make a promo", { music: false, musicFile: "C:\\Music\\song.mp3" });
  assert.match(off, /- No music\./);
  assert.doesNotMatch(off, /own track/);
});

test("skipping the song's intro", () => {
  const p = improveVideoPrompt("make a promo", { musicFile: "C:\\Music\\song.mp3", musicStart: 4 });
  assert.ok(p.includes("--set music_start=4,"), p);
  assert.ok(p.includes("(--start 4)"), p);
  assert.doesNotMatch(improveVideoPrompt("make a promo", { musicFile: "C:\a.mp3" }), /music_start/);
  assert.doesNotMatch(improveVideoPrompt("make a promo", { music: false, musicStart: 4 }), /music_start/);
  assert.doesNotMatch(improveVideoPrompt("make a promo", { musicStart: -3 }), /music_start/);
});

test("voiceover voice", () => {
  const female = improveVideoPrompt("make a promo", { voice: true, voiceGender: "female" });
  assert.match(female, /- A female voiceover/);
  assert.match(female, /en-US-AriaNeural/);
  assert.match(improveVideoPrompt("make a promo", { voice: true, voiceGender: "male" }), /- A male voiceover.*--set voice=yes --set narrator=en-US-AndrewNeural.*vo: "\.\.\."/);
  assert.match(improveVideoPrompt("make a promo", { voice: false, voiceGender: "female" }), /- No voiceover\./);
  const words = videoDefaults("make a promo with a female voiceover");
  assert.equal(words.voice, true);
  assert.equal(words.voiceGender, "female");
  assert.equal(videoDefaults("make a promo").voiceGender, "male");
});

test("the user's own pictures and clips go behind the words", () => {
  assert.doesNotMatch(improveVideoPrompt("make a promo"), /media:/);
  const p = improveVideoPrompt("make a promo", { media: ["C:\\Pics\\photo.jpg", '"D:\\Trip\\photo.JPG"', "C:\\Clips\\beach.mp4", "C:\\notes.txt"] });
  // Two files of one name stay two; quotes from "Copy as path" are dropped; a file that is no picture is left out.
  assert.ok(p.includes('copy "C:\\Pics\\photo.jpg" as $run/media/photo.jpg, "D:\\Trip\\photo.JPG" as $run/media/photo-2.JPG, "C:\\Clips\\beach.mp4" as $run/media/beach.mp4,'));
  assert.ok(p.includes('put media: ["media/photo.jpg", "media/photo-2.JPG", "media/beach.mp4"] in the FILM block'));
  assert.doesNotMatch(p, /notes\.txt|""/);
  assert.match(p, /behind every shot with no picture of its own/);
});

test("isMediaFile", () => {
  assert.equal(isMediaFile("C:\\Pics\\Photo.JPG"), true);
  assert.equal(isMediaFile('"C:\\Clips\\a b.mov"'), true);
  assert.equal(isMediaFile("song.mp3"), false);
  assert.equal(isMediaFile("notes.txt"), false);
});

test("isAudioFile", () => {
  assert.equal(isAudioFile("C:\\Music\\Song.MP3"), true);
  assert.equal(isAudioFile("beat.wav"), true);
  assert.equal(isAudioFile("clip.mp4"), false);
  assert.equal(isAudioFile("notes.txt"), false);
});

test("a length from the words stays in range", () => {
  assert.equal(videoDefaults("make a 10 minute video").seconds, 180);
  assert.equal(videoDefaults("make a 2s video").seconds, 5);
  assert.match(improveVideoPrompt("make a 10 minute video", { seconds: 999 }), /- Length: 180s\./);
  assert.match(improveVideoPrompt("make a 2s video", { seconds: 0 }), /- Length: 5s\./);
});

test("a built-in track", () => {
  const p = improveVideoPrompt("make a promo", { track: "funk-parade.mp3" });
  assert.match(p, /- Music: the built-in "Funk Parade" track/);
  assert.ok(p.includes("use_skill motion-video file music/funk-parade.mp3"));
  assert.ok(p.includes("--set music=funk-parade.mp3"));
  // The user's own file wins over a track; music off wins over both.
  assert.match(improveVideoPrompt("make a promo", { track: "funk-parade.mp3", musicFile: "C:\a.mp3" }), /own track/);
  assert.match(improveVideoPrompt("make a promo", { track: "funk-parade.mp3", music: false }), /- No music\./);
  // A track shorter than the film, or a name that is no track: the brief picks.
  assert.match(improveVideoPrompt("make a promo", { track: "funk-parade.mp3", seconds: 90 }), /- Music: the track the brief names/);
  assert.match(improveVideoPrompt("make a promo", { track: "nope.mp3" }), /- Music: the track the brief names/);
  assert.equal(videoDefaults("make a promo").track, "");
});

test("trackFits", () => {
  const geometric = VIDEO_TRACKS.find((t) => t.file === "geometric-motion.mp3");
  // 45s, played from its first hit at 6.48s: 38.5s of music, a second spare.
  assert.equal(trackFits(geometric, 37), true);
  assert.equal(trackFits(geometric, 38), false);
});

test("every track is in the kit", () => {
  const brief = readFileSync(new URL("../../src-tauri/skills/motion-video/assets/make-brief.mjs", import.meta.url), "utf8");
  for (const track of VIDEO_TRACKS) {
    assert.ok(existsSync(new URL(`../../src-tauri/skills/motion-video/music/${track.file}`, import.meta.url)), `${track.file} missing`);
    assert.ok(brief.includes(`"${track.file}"`), `${track.file} not in make-brief TRACKS`);
    assert.ok(brief.includes(`"${track.file}": ${track.start},`), `${track.file} start differs from make-brief TRACK_START`);
  }
});

test("speed", () => {
  assert.equal(videoDefaults("make a promo").speed, 1.25);
  assert.equal(videoDefaults("make a promo, 2x faster").speed, 2);
  assert.equal(videoDefaults("make a fast-paced promo").speed, 1.5);
  assert.equal(videoDefaults("make a much faster promo").speed, 2);
  const one = improveVideoPrompt("make a promo", { speed: 1.5 });
  assert.match(one, /- Speed: 1\.5x/);
  assert.ok(one.includes("--set speed=1.5"));
  assert.ok(one.includes("speed: 1.5 in the FILM block"));
  const each = improveVideoPrompt("make a promo", { speed: { text: 1, elements: 1.5, transitions: 2, typing: 1.25 } });
  assert.ok(each.includes("--set speed=text=1,elements=1.5,transitions=2,typing=1.25"));
  assert.ok(each.includes("speed: {text:1,elements:1.5,transitions:2,typing:1.25} in the FILM block"));
  assert.match(each, /text 1x, elements 1\.5x, transitions 2x, typing 1\.25x/);
  // Out of range falls back to the words' speed, like a bad length.
  assert.match(improveVideoPrompt("make a promo", { speed: 9 }), /- Speed: 1\.25x/);
});

test("the read-first turn: the ask plus a line the agent knows, shown without it", () => {
  const sent = readFirstPrompt("make a 20s promo for my app");
  assert.ok(isReadFirst(sent));
  assert.equal(withoutReadFirst(sent), "make a 20s promo for my app");
  assert.equal(withoutReadFirst("make a promo"), "make a promo");
  assert.ok(!isReadFirst("make a promo"));
  // agent.rs matches these opening words to keep the film gates off.
  assert.ok(VIDEO_READ_FIRST.startsWith("(Video questions next:"));
  assert.ok(readFirstPrompt("make a promo").includes(VIDEO_READ_FIRST));
});
