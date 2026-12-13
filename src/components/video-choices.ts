// The video steps a Send opens: they turn a short video request into one whose every
// detail is something the motion-video kit checks. The user's own words stay
// first and unchanged; the details go below them. The video steps (look, shape
// and length, sound, what it shows) fill in a `VideoChoices`; whatever the user
// did not choose comes from their words (a length, a shape, no music), else a
// sensible default. Nothing about the product itself is invented here - the
// features shown come from the user or the app's own feature list, which the
// run builds (inventory.mjs) and the claims gate checks.
//
// No picture imports here, so `node --test` can load this file on its own
// (video-choices.test.mjs); the looks and their thumbs live in video-prompt.ts.

/**
 * A reference video the user can ask the film to copy, from Improve's picker.
 * The app bundles a sheet of frames from each (src-tauri/skills/motion-video/looks/
 * <id>.jpg, a BUILTIN_MEDIA file), which the run opens through use_skill and
 * hands make-brief.mjs as its --refs: the brief then builds to that design.
 * A look with a `template` is one of the kit's own templates instead: the brief
 * is set to it, and there is no sheet to copy.
 */
export interface VideoLook {
  id: string;
  name: string;
  /** One line on what the look is, for the picker and the prompt. */
  blurb: string;
  thumb: string;
  /** The brief's look (make-brief.mjs --set look=...) this card picks. */
  template?: string;
}

export type Shape = "vertical" | "landscape" | "square";
export type VoiceGender = "male" | "female";
/** The kit's templates: v1 on their original grounds, v2 the same films on pure white. */
export type TemplateVersion = "v1" | "v2";
/** What the film shows: the open project, a website, an app on this PC, an Android app. */
export type Source = "project" | "website" | "desktop" | "android";

/** The parts of a film FILM.speed can speed up on their own (motion.js M.speeds). */
export type SpeedPart = "text" | "elements" | "transitions" | "typing";
export const SPEED_PARTS: SpeedPart[] = ["text", "elements", "transitions", "typing"];
/** One speed for everything, or one per part. 1 is the templates' own pace. */
export type Speed = number | Record<SpeedPart, number>;
/** The speed when the words name none: the templates' own pace reads slow. */
export const DEFAULT_SPEED = 1.25;
const MIN_SPEED = 0.5;
const MAX_SPEED = 3;

/** Everything the video steps ask. Empty strings mean "leave it to the kit". */
export interface VideoChoices {
  look: VideoLook | null;
  /** Which set of templates the film is built on. */
  version: TemplateVersion;
  shape: Shape;
  seconds: number;
  speed: Speed;
  music: boolean;
  /** A built-in song's file (one of VIDEO_TRACKS); "" for the track the brief picks. */
  track: string;
  /** The user's own song on this PC; wins over `track`. */
  musicFile: string;
  /** Seconds cut from the song's start: an intro or a channel's branding jingle. */
  musicStart: number;
  sfx: boolean;
  voice: boolean;
  voiceGender: VoiceGender;
  source: Source;
  /** The website's address, when `source` is "website". */
  link: string;
  /** The features to show, in the user's words and order. */
  features: string;
  /** The last words on screen. */
  ending: string;
  /** The user's own pictures and clips on this PC, laid soft behind the words. */
  media: string[];
}

/**
 * What a film made in code is called: a motion video, an ad, a promo, a trailer.
 * A bare "video" is none of them - it is also an AI clip ("generate a video of
 * waves", the generate_video tool's), a hero clip, a file - and a bare "promo"
 * is also a code field ("a promo code") or a page block.
 */
const FILM =
  String.raw`(?:motion (?:videos?|graphics?)|video motion|(?:promo|promotional|launch|product|explainer|demo|kinetic|teaser) videos?|videos? (?:ads?|adverts?|advertisements?|promos?|trailers?)|ads? videos?|(?:tiktok|reels?|shorts?) ads?|logo reveals?|trailers?|promos?(?!\s*(?:codes?|banners?|bar|pricing|price|popup|modal|badge)\b))\b(?!\s+(?:section|page|gallery|carousel|slider|modal|popup|tab)\b)`;
/**
 * Words that open a new clause: past one, a making word no longer governs the
 * phrase after it ("tell me how they create like this motion video" is no order).
 * agent.rs (CLAUSE_WORDS) keeps the same list for the film's gates.
 */
const CLAUSE = "like|how|that|which|what|when|where|why|and|or|but|to|of|in|on|for|with|about|from|by|as|at|than|if|so|is|are|was|were|be|can|could|would|should|will";
/** A making word, up to five modifiers ("a brand-new 26-second vertical"), then the film. */
const MAKES_FILM = new RegExp(
  String.raw`\b(?:make|create|generate|produce|render|film|shoot|edit|remake|need|want)\s+(?:(?!(?:${CLAUSE})\b)[\w:'-]+\s+){0,5}${FILM}`,
  "i"
);

/** Words of code about a video (a player, a tag, a hero clip), not of a film to make. */
const VIDEO_CODE = /\b(player|component|autoplay|embed|element|codec|muted|html|css|react|hero video|background video|video (file|url|link|tag|element))\b/i;
/** A question about video ("what video should I make?") is talk, not an order. */
const QUESTION_START = /^\s*(what|which|how|why|where|when|should|does|do|is|are)\b/i;

/**
 * True when a draft asks for a motion video to be made, not just mentions one:
 * a Send of it opens the video steps. A making word has to govern the film, so
 * an AI clip ("generate a video of the sea"), a tweak to a page that has a
 * video, and a lookup ("list the motion videos I made") go through untouched.
 * This is a coding app, so a request about a video player or a hero clip is
 * code. "do" is not a making word - "what video formats do you support?" is a
 * question.
 */
export function asksForVideo(text: string): boolean {
  return MAKES_FILM.test(text) && !VIDEO_CODE.test(text) && !QUESTION_START.test(text);
}

/** The marker line the improved prompt opens its details with. */
export const DETAILS_HEADING = "Video details (each one is checked, and reported at the end):";

/** True when a draft already carries the details (improving twice adds nothing). */
export function isImproved(text: string): boolean {
  return text.includes(DETAILS_HEADING);
}

/**
 * The line a video ask is first sent with: the AI reads the request and says
 * what it understood, builds nothing, and the video steps open under its
 * reply. agent.rs (VIDEO_READ_FIRST) keeps the film's gates off for that turn
 * by its opening words, so they must stay the same in both places.
 */
export const VIDEO_READ_FIRST =
  "(Video questions next: read this request and say in two or three short lines what film you understood - the product, who it is for, the message - and anything unclear. Use no tools and build nothing yet: the app asks the video questions under your reply, and the film is made once they are answered.)";

/** The ask as the read-first turn sends it. */
export function readFirstPrompt(text: string): string {
  return `${text}\n\n${VIDEO_READ_FIRST}`;
}

/** True for a message sent as the read-first turn. */
export function isReadFirst(text: string): boolean {
  return text.endsWith(VIDEO_READ_FIRST);
}

/** The user's own words of a read-first message (any other text as it is). */
export function withoutReadFirst(text: string): string {
  return isReadFirst(text) ? text.slice(0, -VIDEO_READ_FIRST.length).trimEnd() : text;
}

const SIZES: Record<Shape, string> = { vertical: "1080x1920", landscape: "1920x1080", square: "1080x1080" };
/** The free edge-tts voices make-voice.mjs reads with, one per choice. */
const VOICES: Record<VoiceGender, string> = { male: "en-US-AndrewNeural", female: "en-US-AriaNeural" };

export interface VideoTrack {
  /** The file in src-tauri/skills/motion-video/music/, a BUILTIN_MEDIA file. */
  file: string;
  name: string;
  /** Whole seconds of music; a longer film would run on in silence. */
  seconds: number;
  /** Seconds the kit cuts off its start so its first hit is the film's first frame (make-brief TRACK_START). */
  start: number;
}

/** The kit's built-in songs the Sound step offers (make-brief.mjs TRACKS). */
export const VIDEO_TRACKS: VideoTrack[] = [
  { file: "geometric-motion.mp3", name: "Geometric Motion", seconds: 45, start: 6.48 },
  { file: "boom-bap-90s.mp3", name: "Boom Bap", seconds: 90, start: 0.08 },
  { file: "beatbox-remix.mp3", name: "Beatbox Remix", seconds: 90, start: 1.88 },
  { file: "mic-check-freestyle.mp3", name: "Mic Check Freestyle", seconds: 90, start: 0.02 },
  { file: "funk-parade.mp3", name: "Funk Parade", seconds: 68, start: 4.73 },
  { file: "jingle-funk.mp3", name: "Jingle Funk", seconds: 66, start: 11.09 },
  { file: "strut-funk.mp3", name: "Strut Funk", seconds: 109, start: 0.71 },
  { file: "groovy-energetic.mp3", name: "Groovy Energetic", seconds: 178, start: 1.08 },
];

/** True when the track, from its first hit, lasts the whole film with a second spare (make-brief's rule). */
export function trackFits(track: VideoTrack, seconds: number): boolean {
  return seconds <= track.seconds - track.start - 1;
}

/** True for a file the music slot can take (the kit's mixer reads it with ffmpeg). */
export function isAudioFile(path: string): boolean {
  return /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|wma)$/i.test(path.trim());
}

/** True for a picture or clip the templates can lay behind the words (motion.js M.backdrops). */
export function isMediaFile(path: string): boolean {
  return /\.(png|jpe?g|webp|gif|avif|bmp|mp4|webm|mov|m4v)$/i.test(path.trim().replace(/^"+|"+$/g, ""));
}
const MIN_SECONDS = 5;
const MAX_SECONDS = 180;

/** What the user's words already say; the steps open on these. */
export function videoDefaults(prompt: string): VideoChoices {
  const text = prompt.trim().toLowerCase();
  const seconds = /(\d+(?:\.\d+)?)[\s-]*(?:s|sec|secs|second|seconds)\b/.exec(text);
  const minutes = /(\d+(?:\.\d+)?)[\s-]*(?:min|mins|minute|minutes)\b/.exec(text);
  const demo = /\b(demo|walkthrough|walk through|tutorial|how (it|to) works?|explainer)\b/.test(text);
  let shape: Shape | null = null;
  if (/\b(vertical|portrait|9:16|reels?|tiktok|shorts|story|stories)\b/.test(text)) shape = "vertical";
  else if (/\b(landscape|horizontal|16:9|youtube|widescreen)\b/.test(text)) shape = "landscape";
  else if (/\b(square|1:1)\b/.test(text)) shape = "square";
  const asked = seconds ? Number(seconds[1]) : minutes ? Number(minutes[1]) * 60 : shape === "square" ? 15 : demo ? 60 : 30;
  // "a 10 minute video" is held to the longest the kit makes, not dropped.
  const length = Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, asked));
  const link = /https?:\/\/\S+/i.exec(prompt.trim())?.[0] ?? "";
  // The same words make-brief.mjs reads for its speed slot.
  const timesFaster = /\b(\d(?:\.\d+)?)\s*x\s*(faster|speed)\b/.exec(text);
  const speed = timesFaster
    ? Math.min(MAX_SPEED, Math.max(MIN_SPEED, Number(timesFaster[1])))
    : /\b(much|way|super|very) (faster|quicker)|\bvery fast\b/.test(text)
    ? 2
    : /\b(faster|quicker|fast[- ]paced|snappy|speed (it|this) up)\b/.test(text)
    ? 1.5
    : DEFAULT_SPEED;
  return {
    look: null,
    // The same words make-brief.mjs reads for its version slot.
    version: /\b(v2|white (back)?ground|light (back)?ground|on white|all white)\b/.test(text) ? "v2" : "v1",
    shape: shape ?? "vertical",
    seconds: length,
    speed,
    music: !/\b(no|without)\s+(background\s+)?music\b/.test(text),
    track: "",
    musicFile: "",
    musicStart: 0,
    sfx: !/\b(no|without)\s+(sound\s+effects?|sfx|click sounds?)\b/.test(text),
    voice: /\b(no|without)\s+(voice|voiceover|voice-over|narration)\b/.test(text)
      ? false
      : /\b(voice|voiceover|voice-over|narrat\w*)\b/.test(text),
    voiceGender: /\b(female|woman|woman's|girl)\b/.test(text) ? "female" : "male",
    source: link ? "website" : /\b(apk|android)\b/.test(text) ? "android" : "project",
    link,
    features: "",
    ending: "",
    media: [],
  };
}

const speedOk = (n: number) => Number.isFinite(n) && n >= MIN_SPEED && n <= MAX_SPEED;

/** The speed line: what it reads as, and how make-brief and the FILM block take it. */
function speedLine(speed: Speed): string {
  const each = typeof speed === "object";
  const shown = each ? SPEED_PARTS.map((k) => `${k} ${speed[k]}x`).join(", ") : `${speed}x`;
  const arg = each ? SPEED_PARTS.map((k) => `${k}=${speed[k]}`).join(",") : String(speed);
  const film = each ? `{${SPEED_PARTS.map((k) => `${k}:${speed[k]}`).join(",")}}` : String(speed);
  return `- Speed: ${shown} - run make-brief.mjs with --set speed=${arg}, put speed: ${film} in the FILM block, and give it as many shots as the TEMPLATE line says.`;
}

/** The line that says where the pictures come from: always fresh, never old footage. */
function sourceLine(source: Source, link: string): string {
  const fresh = "do not reuse old footage or an old run folder.";
  if (source === "website" && link) return `- Film the website ${link} (make-brief.mjs --set kind=web): take fresh pictures of it now with capture-site; ${fresh}`;
  if (source === "desktop") return `- Film the app running on this PC (make-brief.mjs --set kind=desktop): take fresh pictures of it now with capture-desktop; ${fresh}`;
  if (source === "android") return `- Film the Android app (make-brief.mjs --set kind=apk): take fresh pictures of it now with capture-apk; ${fresh}`;
  return `- Take fresh pictures of the real product now (capture-site, capture-apk or capture-desktop); ${fresh}`;
}

/**
 * The backdrops line: each file copied into the run under a name of its own
 * (two "photo.jpg" from two folders stay two), listed in FILM.media.
 */
function mediaLine(files: string[]): string {
  const used = new Set<string>();
  const names = files.map((file) => {
    const base = file.split(/[\\/]/).pop() ?? file;
    const dot = base.lastIndexOf(".");
    let name = base;
    for (let k = 2; used.has(name.toLowerCase()); k++) name = `${base.slice(0, dot)}-${k}${base.slice(dot)}`;
    used.add(name.toLowerCase());
    return `media/${name}`;
  });
  const copies = files.map((file, k) => `"${file}" as $run/${names[k]}`).join(", ");
  return `- The user's own pictures and clips: copy ${copies}, and put media: [${names.map((n) => `"${n}"`).join(", ")}] in the FILM block. The template lays them, blurred and toned to each shot's colours, behind every shot with no picture of its own, in a shuffled order (a shot's bg: "media/<name>" pins one there, bg: false keeps its plain ground). One that shows the product itself may also be a shot's own img. The darklight template has no backdrops: with it, leave them out.`;
}

/**
 * The user's prompt, then the checkable details: each choice the user made in
 * the steps, and for the rest what their words say. With a `look`, the film
 * copies that reference video's design instead of the template the brief would
 * pick. `run` names the film's own run folder: two chats filming at once both
 * took the next free "run-8", and one film got the other's music (Nov 3).
 */
export function improveVideoPrompt(prompt: string, choices: Partial<VideoChoices> = {}, run = Date.now().toString(36)): string {
  const original = prompt.trim();
  const defaults = videoDefaults(original);
  const c: VideoChoices = { ...defaults, ...choices };
  const lengthOk = Number.isFinite(c.seconds) && c.seconds >= MIN_SECONDS && c.seconds <= MAX_SECONDS;
  const seconds = lengthOk ? c.seconds : defaults.seconds;
  const asked = c.speed;
  const speed = typeof asked === "object"
    ? SPEED_PARTS.every((k) => speedOk(asked[k])) ? asked : defaults.speed
    : speedOk(asked) ? asked : defaults.speed;
  const { look } = c;
  const features = c.features.trim();
  const ending = c.ending.trim();
  // Explorer's "Copy as path" wraps the path in quotes; the line adds its own.
  const musicFile = c.musicFile.trim().replace(/^"+|"+$/g, "");
  const musicStart = c.music && Number.isFinite(c.musicStart) && c.musicStart > 0 ? Math.min(60, Math.round(c.musicStart * 10) / 10) : 0;
  const media = (c.media ?? []).map((file) => file.trim().replace(/^"+|"+$/g, "")).filter(isMediaFile);
  // A track too short for the film is dropped, like a length out of range.
  const track = VIDEO_TRACKS.find((t) => t.file === c.track && trackFits(t, seconds));

  // The first line names the kit's fast path: without it a model skips the
  // motion-video skill and hand-writes its own scene, renderer and beat finder.
  //
  // A card with a `template` is one of the kit's own finished films, filled in.
  // Every other card - including every one on the vetted shelf - is a design
  // to copy: the sheet is opened, viewed, and passed as --refs, which is what
  // makes make-brief set look "reference" and print the scene library
  // (video/library-film.html) as the TEMPLATE, styled to the sheet through
  // FILM.style. Hand-written scenes from scene-starter.html scored 9.8 and
  // still read as slow and unclear (Nov 1), so no card leaves the templates.
  const details = [
    look?.template
      ? `- Load the motion-video skill and follow its fast path with the "${look.name}" template: run make-brief.mjs with --set look=${look.template}, fill only the FILM block of the TEMPLATE it prints (as that line says), and finish with finish-film.mjs. Do not write your own scene or renderer.`
      : look
      ? `- Load the motion-video skill and follow its fast path, built to the "${look.name}" look (${look.blurb.toLowerCase()}): open use_skill motion-video file looks/${look.id}.jpg, view the saved picture (frames of the reference design, in order, left to right then down), and pass its saved path to make-brief.mjs with --refs. The brief then sets look "reference" and prints TEMPLATE: video/library-film.html - copy it and fill only its FILM block: set FILM.style (ground, paper, accent, ink, type, words, cut, texture) to match the design's colour, type and motion, and give each shot one scene from the library that says one new thing. Never copy its words, logos or brand names, and never name a company you can read in the frames - the film is about the user's product. Check the order with review-scene.mjs --grid story, then finish with finish-film.mjs.`
      : "- Load the motion-video skill and follow its fast path: make-brief.mjs picks the template (TEMPLATE line), fill only that template's FILM block, and finish with finish-film.mjs. Do not write your own scene or renderer.",
    `- Run folder: $run = video/run-${run}, new for this film. Never use another run's folder: another chat may be filming in it, and its brief would change this film's music and length.`,
    // Always named: make-brief otherwise reads "white" in the ask as v2 and overrides the user's v1 pick.
    c.version === "v2"
      ? "- Template: v2, the same template on a pure white ground. Run make-brief.mjs with --set version=v2."
      : "- Template: v1, the original grounds. Run make-brief.mjs with --set version=v1.",
    `- Length: ${seconds}s. Shape: ${c.shape} ${SIZES[c.shape]}. Run make-brief.mjs with --set duration=${seconds} --set shape=${c.shape}.`,
    speedLine(speed),
    sourceLine(c.source, c.link.trim()),
    features
      ? `- Show these features, in this order: ${features}. Every card and caption names one of them; never show a feature the product does not have.`
      : "- Show 3-5 real features, taken from the product's own feature list; every card and caption names one of them.",
    media.length ? mediaLine(media) : null,
    "- Open on motion in the first second.",
    !c.music
      ? "- No music. Run make-brief.mjs with --set music=none."
      : musicFile
      ? `- Music: the user's own track, "${musicFile}" - run make-brief.mjs with --set music="${musicFile}" and finish-film.mjs with --music "${musicFile}", with the cuts landing on its beat.`
      : track
      ? `- Music: the built-in "${track.name}" track - save it with use_skill motion-video file music/${track.file} and run make-brief.mjs with --set music=${track.file}, with the cuts landing on its beat.`
      : "- Music: the track the brief names, with the cuts landing on its beat.",
    musicStart
      ? `- Start the music ${musicStart}s in (its intro is cut off): run make-brief.mjs with --set music_start=${musicStart}, and make beats.json with the BEATS line it prints (--start ${musicStart}): its beats_sec and drop_sec are then on the film's clock and go into the FILM block as they stand.`
      : null,
    c.sfx
      ? "- Sound effects on every cut, click and keystroke. Run make-brief.mjs with --set sfx=yes."
      : "- No sound effects. Run make-brief.mjs with --set sfx=no.",
    c.voice
      ? `- A ${c.voiceGender} voiceover that says only what the product really does: run make-brief.mjs with --set voice=yes --set narrator=${VOICES[c.voiceGender]}, and give each shot it speaks over a short vo: "..." line in the FILM block (about 2 words per second). finish-film.mjs records the lines and${c.music ? " ducks the music under them" : " mixes them in"}; if it says a line is too long, cut that line and run it again.`
      : "- No voiceover. Run make-brief.mjs with --set voice=no.",
    c.music || c.sfx ? "- Final loudness about -14 LUFS, no clipping." : null,
    ending ? `- End on these words: "${ending}".` : null,
    "- finish-film.mjs scores the film; reach 9/10, and below that re-shoot only the shots the score names, at most twice.",
    "- At the end, list each detail above as passed or failed, with the measured score.",
  ].filter(Boolean);

  return `${original}\n\n${DETAILS_HEADING}\n${details.join("\n")}`;
}
