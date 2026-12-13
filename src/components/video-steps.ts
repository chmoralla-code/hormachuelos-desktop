// The video steps after the look picker (step 1): shape and length, sound, and
// what the film shows. One small card, one step at a time, each answer a chip
// or a short field, every one already set from the user's words. Nothing is
// asked of the AI: the questions are fixed, so they show at once and offline.

import {
  isAudioFile,
  isMediaFile,
  SPEED_PARTS,
  trackFits,
  VIDEO_TRACKS,
  type Shape,
  type Source,
  type SpeedPart,
  type VideoChoices,
  type VoiceGender
} from "./video-choices";
import { showToast } from "./toast";

export interface VideoStepsOptions {
  /** Back from the first of these steps: the look picker again, holding the answers so far. */
  onBack(choices: VideoChoices): void;
  /** The last step's Send. */
  onFinish(choices: VideoChoices): void;
  /** Sends the words as they are, with no details. */
  onSendAsIs(): void;
  /** The system file dialog for the user's own song; no Browse button without it. */
  pickMusic?: () => Promise<string | null>;
  /** The same dialog, every file picked: the user's own pictures and clips; no row without it. */
  pickMedia?: () => Promise<string[]>;
}

/** The look picker is step 1; these are 2 to 5, the last a review of every answer. */
const STEP_COUNT = 5;
/** Each step's name on the stepper, in order. */
const STEP_NAMES = ["Look", "Shape & length", "Sound", "Content", "Review"];

const SPEED_NAMES: Record<SpeedPart, string> = { text: "Text", elements: "Elements", transitions: "Transitions", typing: "Typing" };

function div(className: string, text = ""): HTMLDivElement {
  const el = document.createElement("div");
  el.className = className;
  el.textContent = text;
  return el;
}

function button(className: string, text: string, onClick: () => void): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = className;
  el.textContent = text;
  el.addEventListener("click", onClick);
  return el;
}

/**
 * A step's header: the stepper (each step named, the done ones ticked, this
 * one lit), then the question and a line on why it matters. The look picker
 * (step 1) uses it too, so every step opens the same way.
 */
export function stepHead(step: number, title: string, hint: string): HTMLDivElement {
  const head = div("look-picker-head vs-head");
  const stepper = document.createElement("ol");
  stepper.className = "vs-stepper";
  stepper.setAttribute("aria-label", `Step ${step} of ${STEP_COUNT}`);
  STEP_NAMES.forEach((name, index) => {
    const item = document.createElement("li");
    const state = index + 1 < step ? "is-done" : index + 1 === step ? "is-current" : "";
    item.className = `vs-stepper-item ${state}`.trim();
    if (index + 1 === step) item.setAttribute("aria-current", "step");
    item.append(div("vs-stepper-dot", index + 1 < step ? "✓" : String(index + 1)), div("vs-stepper-name", name));
    stepper.appendChild(item);
  });
  head.append(stepper, div("look-picker-title", title), div("look-picker-hint", hint));
  return head;
}

/** One question with single-choice chips; `pick` runs on a click, `picked` says which chip is lit. */
function chipRow<T>(question: string, options: [T, string][], picked: () => T, pick: (value: T) => void) {
  const row = div("improve-ask-row");
  const chips = div("improve-ask-chips");
  chips.setAttribute("role", "group");
  chips.setAttribute("aria-label", question);
  const paint = () => {
    options.forEach(([value], index) => {
      const chip = chips.children[index] as HTMLElement;
      chip.classList.toggle("is-picked", value === picked());
      chip.setAttribute("aria-pressed", String(value === picked()));
    });
  };
  for (const [value, label] of options) {
    chips.appendChild(
      button("improve-ask-chip", label, () => {
        pick(value);
        paint();
      })
    );
  }
  paint();
  row.append(div("improve-ask-q", question), chips);
  return { row, chips, paint };
}

let fieldIds = 0;

/** One question with a text field; Enter in it moves on. */
function fieldRow(question: string, value: string, placeholder: string, onInput: (text: string) => void, onEnter: () => void) {
  const row = div("improve-ask-row");
  const label = document.createElement("label");
  label.className = "improve-ask-q";
  label.textContent = question;
  const field = document.createElement("input");
  field.type = "text";
  field.className = "improve-ask-input";
  field.value = value;
  field.placeholder = placeholder;
  field.id = `video-step-field-${++fieldIds}`;
  label.htmlFor = field.id;
  field.addEventListener("input", () => onInput(field.value));
  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      onEnter();
    }
  });
  row.append(label, field);
  return row;
}

/** Draw steps 2-4 in `card`, starting from `start` (which is not changed). */
export function renderVideoSteps(card: HTMLDivElement, start: VideoChoices, options: VideoStepsOptions): void {
  const choices: VideoChoices = { ...start };
  let step = 2;

  const next = () => {
    if (step < STEP_COUNT) {
      step += 1;
      show();
    } else {
      options.onFinish({ ...choices });
    }
  };
  const back = () => {
    if (step > 2) {
      step -= 1;
      show();
    } else {
      options.onBack({ ...choices });
    }
  };

  const head = (title: string, hint: string) => stepHead(step, title, hint);
  /** Jump to a step from the review; step 1 is the look picker. */
  const goTo = (target: number) => {
    if (target === 1) options.onBack({ ...choices });
    else {
      step = target;
      show();
    }
  };

  const shapeAndLength = (): HTMLElement[] => {
    const shape = chipRow<Shape>(
      "Shape",
      [["vertical", "Vertical 9:16"], ["landscape", "Landscape 16:9"], ["square", "Square 1:1"]],
      () => choices.shape,
      (value) => (choices.shape = value)
    );
    const seconds = document.createElement("input");
    seconds.type = "number";
    seconds.min = "5";
    seconds.max = "180";
    seconds.className = "improve-ask-input video-steps-seconds";
    seconds.placeholder = "Or seconds";
    seconds.setAttribute("aria-label", "Length in seconds");
    const presets = [15, 30, 60];
    if (!presets.includes(choices.seconds)) seconds.value = String(choices.seconds);
    const length = chipRow<number>(
      "Length",
      presets.map((value) => [value, `${value}s`]),
      () => choices.seconds,
      (value) => {
        choices.seconds = value;
        seconds.value = "";
      }
    );
    seconds.addEventListener("input", () => {
      // Out of range is kept as typed; the prompt falls back to the default for it.
      choices.seconds = seconds.value ? Number(seconds.value) : start.seconds;
      length.paint();
    });
    seconds.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        next();
      }
    });
    length.chips.appendChild(seconds);
    return [head("Shape and length", "How the video is framed, how long it runs, and how fast it moves."), shape.row, length.row, ...speedRows()];
  };

  /**
   * How fast everything moves: one row for the whole film, and "Adjust each"
   * for text, elements, transitions and typing on their own. A part picked on
   * its own turns the speed into one per part; folding them back takes the
   * elements' speed for all.
   */
  const speedRows = (): HTMLElement[] => {
    const options: [number, string][] = [[1, "Normal 1x"], [1.25, "Faster 1.25x"], [1.5, "Much faster 1.5x"], [2, "Fastest 2x"]];
    const each = () => (typeof choices.speed === "object" ? choices.speed : Object.fromEntries(SPEED_PARTS.map((k) => [k, choices.speed])) as Record<SpeedPart, number>);
    const parts = SPEED_PARTS.map((part) =>
      chipRow<number>(SPEED_NAMES[part], options.map(([value]) => [value, `${value}x`]), () => each()[part], (value) => {
        choices.speed = { ...each(), [part]: value };
        whole.paint();
      })
    );
    const whole = chipRow<number | null>("Speed", options, () => (typeof choices.speed === "number" ? choices.speed : null), (value) => {
      choices.speed = value ?? 1;
      parts.forEach((row) => row.paint());
    });
    let open = typeof choices.speed === "object";
    const toggle = button("look-auto video-steps-each", "", () => {
      open = !open;
      if (!open && typeof choices.speed === "object") choices.speed = choices.speed.elements;
      show();
    });
    const show = () => {
      toggle.textContent = open ? "One speed for all" : "Adjust each";
      toggle.setAttribute("aria-expanded", String(open));
      parts.forEach((row) => {
        row.row.hidden = !open;
        row.paint();
      });
      whole.paint();
    };
    whole.chips.appendChild(toggle);
    show();
    return [whole.row, ...parts.map((row) => row.row)];
  };

  /** The user's own song: a path to type or paste, or Browse for the file. It wins over the track chips. */
  const musicFileRow = (onChange: () => void) => {
    const row = fieldRow("Your own music (optional)", choices.musicFile, "A song file on this PC", (text) => {
      choices.musicFile = text;
      onChange();
    }, next);
    const field = row.querySelector("input") as HTMLInputElement;
    const line = div("video-steps-file");
    field.replaceWith(line);
    line.appendChild(field);
    const pickMusic = options.pickMusic;
    if (pickMusic) {
      line.appendChild(
        button("improve-ask-chip", "Browse...", async () => {
          const picked = await pickMusic().catch(() => null);
          if (!picked) return;
          if (!isAudioFile(picked)) {
            showToast("Pick a music file - mp3, wav, m4a, ogg or flac", true);
            return;
          }
          choices.musicFile = picked;
          field.value = picked;
          onChange();
        })
      );
    }
    return row;
  };

  /** "1:08" for 68 seconds. */
  const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  const sound = (): HTMLElement[] => {
    const onOff: [boolean, string][] = [[true, "On"], [false, "Off"]];
    // A track shorter than the video (its length changed in step 2) is dropped.
    if (VIDEO_TRACKS.some((t) => t.file === choices.track && !trackFits(t, choices.seconds))) choices.track = "";
    // No chip is lit while the user's own song is set: it wins over every track.
    const track = chipRow<string | null>(
      "Track",
      [["", "Kit picks"], ...VIDEO_TRACKS.map((t): [string, string] => [t.file, `${t.name} ${clock(t.seconds)}`])],
      () => (choices.musicFile.trim() ? null : choices.track),
      (value) => {
        choices.track = value ?? "";
        choices.musicFile = "";
        (musicFile.querySelector("input") as HTMLInputElement).value = "";
      }
    );
    VIDEO_TRACKS.forEach((t, index) => {
      const chip = track.chips.children[index + 1] as HTMLButtonElement;
      chip.disabled = !trackFits(t, choices.seconds);
      if (chip.disabled) chip.title = `Shorter than your ${choices.seconds}s video`;
    });
    const musicFile = musicFileRow(track.paint);
    // A song that opens on a channel's jingle or a spoken intro: the film starts the music past it.
    const musicStart = fieldRow("Skip the song's intro (seconds)", choices.musicStart ? String(choices.musicStart) : "", "0 - e.g. 4 cuts the first 4 seconds", (text) => {
      const n = Number(text.trim().replace(/s$/i, ""));
      choices.musicStart = Number.isFinite(n) && n > 0 ? n : 0;
    }, next);
    track.row.hidden = !choices.music;
    musicFile.hidden = !choices.music;
    musicStart.hidden = !choices.music;
    const voiceGender = chipRow<VoiceGender>("Voice", [["male", "Male"], ["female", "Female"]], () => choices.voiceGender, (value) => (choices.voiceGender = value)).row;
    voiceGender.hidden = !choices.voice;
    const music = chipRow("Music", onOff, () => choices.music, (value) => {
      choices.music = value;
      track.row.hidden = !value;
      musicFile.hidden = !value;
      musicStart.hidden = !value;
    });
    const voice = chipRow<boolean>("Voiceover", [[false, "Off"], [true, "On"]], () => choices.voice, (value) => {
      choices.voice = value;
      voiceGender.hidden = !value;
    });
    return [
      head("Sound", "Music and sound effects land on the cuts."),
      music.row,
      track.row,
      musicFile,
      musicStart,
      chipRow("Sound effects", onOff, () => choices.sfx, (value) => (choices.sfx = value)).row,
      voice.row,
      voiceGender,
    ];
  };

  /** The user's own pictures and clips: one chip each (a click takes it off), and Add for more. */
  const mediaRow = (pickMedia: () => Promise<string[]>) => {
    const row = div("improve-ask-row");
    const chips = div("improve-ask-chips");
    chips.setAttribute("role", "group");
    chips.setAttribute("aria-label", "Your images and videos");
    const add = button("improve-ask-chip", "Add images & videos...", async () => {
      const picked = await pickMedia().catch(() => []);
      const usable = picked.filter(isMediaFile);
      if (usable.length < picked.length) showToast("Only pictures and clips - png, jpg, webp, gif, mp4, webm or mov", true);
      choices.media = [...new Set([...choices.media, ...usable])];
      paint();
    });
    const paint = () => {
      const files = choices.media.map((file) => {
        const name = file.split(/[\\/]/).pop() ?? file;
        const chip = button("improve-ask-chip is-picked", `${name.length > 26 ? `${name.slice(0, 23)}...` : name} ×`, () => {
          choices.media = choices.media.filter((other) => other !== file);
          paint();
        });
        chip.title = file;
        chip.setAttribute("aria-label", `Remove ${name}`);
        return chip;
      });
      chips.replaceChildren(...files, add);
    };
    paint();
    row.append(div("improve-ask-q", "Your images & videos (optional)"), chips);
    return row;
  };

  const whatItShows = (): HTMLElement[] => {
    const link = fieldRow("Website link", choices.link, "https://yourapp.com", (text) => (choices.link = text), next);
    link.hidden = choices.source !== "website";
    const source = chipRow<Source>(
      "Film",
      [["project", "This project"], ["website", "A website"], ["desktop", "An app on this PC"], ["android", "An Android app"]],
      () => choices.source,
      (value) => {
        choices.source = value;
        link.hidden = value !== "website";
      }
    );
    return [
      head("What it shows", `The AI films the real thing and never makes up a feature.${options.pickMedia ? " Your own images and videos go soft and blurred behind the words." : ""}`),
      source.row,
      link,
      ...(options.pickMedia ? [mediaRow(options.pickMedia)] : []),
      fieldRow("Features to show (optional)", choices.features, "e.g. dark mode, export - or leave it to the AI", (text) => (choices.features = text), next),
      fieldRow("Last words on screen (optional)", choices.ending, "e.g. Download free at yourapp.com", (text) => (choices.ending = text), next),
    ];
  };

  /** Every answer on one page, each with Edit back to its step. */
  const review = (): HTMLElement[] => {
    const asked = choices.speed;
    const speed = typeof asked === "object" ? SPEED_PARTS.map((k) => `${SPEED_NAMES[k]} ${asked[k]}x`).join(", ") : `${asked}x`;
    const music = !choices.music ? "Off"
      : choices.musicFile.trim() ? `Your song: ${choices.musicFile.split(/[\\/]/).pop()}`
      : VIDEO_TRACKS.find((t) => t.file === choices.track)?.name ?? "The kit picks a track";
    const sources: Record<Source, string> = { project: "This project", website: "A website", desktop: "An app on this PC", android: "An Android app" };
    const rows: [string, string, number][] = [
      ["Look", choices.look?.name ?? "The app picks a template", 1],
      ["Template", choices.version === "v2" ? "v2 template - pure white" : "v1 templates - original", 1],
      ["Shape", { vertical: "Vertical 9:16", landscape: "Landscape 16:9", square: "Square 1:1" }[choices.shape], 2],
      ["Length", `${choices.seconds}s`, 2],
      ["Speed", speed, 2],
      ["Music", choices.music && choices.musicStart ? `${music}, from ${choices.musicStart}s` : music, 3],
      ["Sound effects", choices.sfx ? "On" : "Off", 3],
      ["Voiceover", choices.voice ? `On, ${choices.voiceGender}` : "Off", 3],
      ["Film", choices.source === "website" && choices.link.trim() ? `${sources[choices.source]} - ${choices.link.trim()}` : sources[choices.source], 4],
      ["Your images & videos", choices.media.length ? `${choices.media.length} file${choices.media.length === 1 ? "" : "s"}` : "None", 4],
      ["Features", choices.features.trim() || "The AI picks real ones", 4],
      ["Last words", choices.ending.trim() || "The AI writes them", 4],
    ];
    const list = document.createElement("dl");
    list.className = "vs-review";
    for (const [name, value, target] of rows) {
      const row = div("vs-review-row");
      const term = document.createElement("dt");
      term.textContent = name;
      const detail = document.createElement("dd");
      detail.textContent = value;
      const edit = button("vs-review-edit", "Edit", () => goTo(target));
      edit.setAttribute("aria-label", `Edit ${name.toLowerCase()}`);
      row.append(term, detail, edit);
      list.appendChild(row);
    }
    return [head("Review and send", "Check each choice; Edit goes back to its step."), list];
  };

  const show = () => {
    const body = step === 2 ? shapeAndLength() : step === 3 ? sound() : step === 4 ? whatItShows() : review();
    const nav = div("improve-ask-actions video-steps-nav");
    const left = div("video-steps-left");
    left.appendChild(button("vs-btn vs-btn-secondary", "Back", back));
    left.appendChild(button("look-auto", "Send as is", options.onSendAsIs));
    const primary = button("improve-ask-go", step < STEP_COUNT ? "Next" : "Send video", next);
    nav.append(left, primary);
    card.replaceChildren(...body, nav);
    // On the review, Enter must not send before the user has read it.
    (step < STEP_COUNT ? primary : card.querySelector<HTMLElement>(".vs-review-edit") ?? primary).focus();
  };

  show();
}
