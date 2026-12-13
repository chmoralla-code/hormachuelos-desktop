import { api, mediaUrl } from "../ipc";
import { icon } from "./icons";


let lightboxEl: HTMLElement | null = null;

function onLightboxKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape") closeVideoLightbox();
}

/** Put the big copy away; the clip stops with it. */
export function closeVideoLightbox() {
  if (!lightboxEl) return;
  lightboxEl.querySelector("video")?.pause();
  lightboxEl.remove();
  lightboxEl = null;
  document.removeEventListener("keydown", onLightboxKeyDown);
}

/** The whole clip, centred over the app. */
export function openVideoLightbox(src: string, title: string) {
  closeVideoLightbox();
  const overlay = document.createElement("div");
  overlay.className = "image-lightbox";
  const video = document.createElement("video");
  video.src = src;
  video.controls = true;
  video.autoplay = true;
  video.playsInline = true;
  video.title = title;
  const close = document.createElement("button");
  close.className = "image-lightbox-close";
  close.type = "button";
  close.title = "Close";
  close.appendChild(icon("x", 18));
  close.addEventListener("click", () => closeVideoLightbox());
  overlay.appendChild(video);
  overlay.appendChild(close);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closeVideoLightbox();
  });
  document.body.appendChild(overlay);
  lightboxEl = overlay;
  document.addEventListener("keydown", onLightboxKeyDown);
  void video.play().catch(() => {});
}

/** "0:42", or "1:02:03" past an hour. Empty while the length is unknown. */
function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${rest}`;
  return `${minutes}:${rest}`;
}

/** Jump a clip by whole seconds, the way every player's skip buttons do. */
function skip(video: HTMLVideoElement, seconds: number) {
  if (video.readyState === 0) return;
  const limit = Number.isFinite(video.duration)
    ? video.duration
    : video.currentTime + seconds;
  video.currentTime = Math.max(0, Math.min(video.currentTime + seconds, limit));
}

function cardButton(name: string, title: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = "video-btn";
  button.type = "button";
  button.title = title;
  button.appendChild(icon(name, 15));
  return button;
}

/** The clip is gone or unplayable: keep the card, say so plainly. */
function showMissing(frame: HTMLElement, name: HTMLElement, reason: string) {
  const label = document.createElement("div");
  label.className = "video-missing";
  label.appendChild(icon("film", 20));
  const text = document.createElement("span");
  text.textContent = reason;
  label.appendChild(text);
  frame.replaceChildren(label);
  name.classList.add("video-meta-gone");
}

/** Silence every clip inside a node that is about to be cleared away. */
export function releaseClips(root: HTMLElement) {
  for (const clip of Array.from(root.querySelectorAll("video"))) {
    clip.pause();
  }
}

/**
 * A staged video in the composer: a chip the size of an image's, not the whole
 * player. The thumbnail is the clip's first frame, and a click plays it over
 * the app. The full card is kept for the sent bubble, where there is room.
 */
export function videoChip(opts: {
  path: string;
  name: string;
  sizeText: string;
  onRemove?: (() => void) | null;
}): HTMLElement {
  const chip = document.createElement("div");
  chip.className = "attach-chip kind-video video-chip";
  chip.title = `${opts.path}\n${opts.sizeText}`;

  const thumb = document.createElement("button");
  thumb.type = "button";
  thumb.className = "video-chip-thumb";
  thumb.title = "Play";
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "metadata";
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  const play = document.createElement("span");
  play.className = "video-chip-play";
  play.appendChild(icon("play", 12));
  thumb.append(video, play);
  thumb.addEventListener("click", (event) => {
    event.stopPropagation();
    const src = video.currentSrc || video.src;
    if (src) openVideoLightbox(src.replace(/#t=[\d.]+$/, ""), opts.name);
  });
  chip.appendChild(thumb);

  const meta = document.createElement("span");
  meta.className = "attach-meta";
  const name = document.createElement("span");
  name.className = "attach-name";
  name.textContent = opts.name;
  const size = document.createElement("span");
  size.className = "attach-size";
  size.textContent = opts.sizeText;
  const showLength = () => {
    const length = formatDuration(video.duration);
    size.textContent = length ? `${opts.sizeText} · ${length}` : opts.sizeText;
  };
  video.addEventListener("loadedmetadata", showLength);
  video.addEventListener("durationchange", showLength);
  const gone = (reason: string) => {
    thumb.disabled = true;
    thumb.replaceChildren(icon("film", 15));
    size.textContent = reason;
    name.classList.add("video-meta-gone");
  };
  video.addEventListener("error", () => gone("Cannot be played here"));
  meta.append(name, size);
  chip.appendChild(meta);

  if (opts.onRemove) {
    const remove = document.createElement("button");
    remove.className = "attach-remove";
    remove.type = "button";
    remove.title = "Remove";
    remove.appendChild(icon("x", 12));
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      opts.onRemove?.();
    });
    chip.appendChild(remove);
  }

  void api
    .allowMedia(opts.path)
    .then(() => {
      video.src = `${mediaUrl(opts.path)}#t=0.1`;
    })
    .catch(() => gone("No longer on disk"));

  return chip;
}

export function videoCard(opts: {
  path: string;
  name: string;
  sizeText: string;
  onRemove?: (() => void) | null;
}): HTMLElement {
  const card = document.createElement("div");
  card.className = "video-card";
  card.title = opts.path;

  const frame = document.createElement("div");
  frame.className = "video-frame";
  const video = document.createElement("video");
  video.className = "video-surface";
  video.controls = true;
  video.preload = "metadata";
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  frame.appendChild(video);
  card.appendChild(frame);

  const bar = document.createElement("div");
  bar.className = "video-bar";
  const rewind = cardButton("rewind", "Back 10 seconds");
  rewind.addEventListener("click", () => skip(video, -10));
  const forward = cardButton("forward", "Forward 10 seconds");
  forward.addEventListener("click", () => skip(video, 10));
  const expand = cardButton("expand", "Expand");
  expand.classList.add("video-expand");
  expand.addEventListener("click", () => {
    const src = video.currentSrc || video.src;
    if (src) openVideoLightbox(src, opts.name);
  });
  bar.append(rewind, forward, expand);
  card.appendChild(bar);

  const meta = document.createElement("div");
  meta.className = "video-meta";
  const mark = document.createElement("span");
  mark.className = "video-meta-icon";
  mark.appendChild(icon("film", 14));
  const name = document.createElement("span");
  name.className = "video-meta-name";
  name.textContent = opts.name;
  const facts = document.createElement("span");
  facts.className = "video-meta-facts";
  facts.textContent = opts.sizeText;
  const showLength = () => {
    const length = formatDuration(video.duration);
    facts.textContent = length
      ? opts.sizeText
        ? `${opts.sizeText} · ${length}`
        : length
      : opts.sizeText;
  };
  video.addEventListener("loadedmetadata", showLength);
  video.addEventListener("durationchange", showLength);
  video.addEventListener("error", () =>
    showMissing(frame, name, "This video cannot be played here")
  );
  meta.append(mark, name, facts);
  if (opts.onRemove) {
    const remove = document.createElement("button");
    remove.className = "attach-remove";
    remove.type = "button";
    remove.title = "Remove";
    remove.appendChild(icon("x", 12));
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      video.pause();
      opts.onRemove?.();
    });
    meta.appendChild(remove);
  }
  card.appendChild(meta);

  void api
    .allowMedia(opts.path)
    .then(() => {
      // The fragment paints a frame instead of a black rectangle before play.
      video.src = `${mediaUrl(opts.path)}#t=0.1`;
    })
    .catch(() => showMissing(frame, name, "This video is no longer on disk"));

  return card;
}
