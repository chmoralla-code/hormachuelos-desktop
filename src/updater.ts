/**
 * Update watch.
 *
 * The website hosts `downloads/latest.json`; whenever it names a version
 * newer than the one running, the header's version stamp grows a small
 * "Update → 0.1.50" pill. Nothing opens on its own. A click on the pill opens
 * the update card: what is new first, then "Update and restart", which
 * downloads in the card (the pill counts along) and installs
 * (`updateInPlace`). On Windows the installer closes the app and reopens it on
 * the new version by itself.
 */
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { getVersion } from "@tauri-apps/api/app";
import { greetAfterUpdate } from "./update-scene";
import { invoke } from "@tauri-apps/api/core";
import { confirmAction } from "./components/confirm";

/** Where a Linux copy installed from the .deb gets its new version. */
const LINUX_PAGE = "https://hormachuelos.com/linux";

/** What such a copy is told to do with the new package. */
const LINUX_PACKAGE_HINT =
  "This copy was installed from the .deb package, which updates by installing the new one. Download it, then open it or run: sudo apt install ./HORMACHUELOS-Linux.deb - your chats and settings stay.";

/** Where a Mac copy that cannot replace itself (`mac_temporary_place`) gets
 *  the new version, and how it is put where it lasts. */
const MAC_PAGE = "https://hormachuelos.com/mac";
const MAC_PLACE_HINT =
  "This copy runs from the download window or the Downloads folder, so it cannot replace itself. Download the new version, drag HORMACHUELOS into Applications and open it from there - your chats and settings stay.";

/** True on a Linux desktop. */
function isLinux(): boolean {
  return /linux/i.test(navigator.userAgent) && !/android/i.test(navigator.userAgent);
}

/** Running apps re-check this often, so a publish reaches them within minutes. */
const CHECK_EVERY_MS = 2 * 60_000;

/** Focus trips a check too; this floor keeps a flurry of them to one. */
const RECHECK_FLOOR_MS = 15_000;

let promptVisible = false;
let checking = false;
/** The last update a check found - what the header's Update pill opens. */
let pendingUpdate: Update | null = null;
/** When the last check went out, so window focus cannot hammer the server. */
let lastCheckMs = 0;
/** Told when an update is found, so the header can name it on its pill. */
let onFound: ((version: string) => void) | null = null;
/** Told how an update in place goes, so the header's pill counts along. */
let onUpdateState: ((state: InPlaceState) => void) | null = null;

/** Watch for updates for the life of the app. Call once at startup. */
export function startUpdateWatch(
  onUpdateFound?: (version: string) => void,
  onState?: (state: InPlaceState) => void
) {
  onFound = onUpdateFound ?? null;
  onUpdateState = onState ?? null;
  // The first start on a new version says once that the update landed.
  void getVersion().then(greetAfterUpdate).catch(() => {});
  void warnIfTemporaryPlace();
  // Dev builds skip the check so coding sessions are never interrupted.
  if (import.meta.env.DEV) return;
  void checkForUpdate();
  window.setInterval(() => void checkForUpdate(), CHECK_EVERY_MS);
  // Coming back to the app is exactly when a waiting update should be
  // noticed, so a return trips a check instead of waiting out the timer.
  const recheck = () => {
    if (document.visibilityState === "visible") void checkForUpdate();
  };
  window.addEventListener("focus", recheck);
  document.addEventListener("visibilitychange", recheck);
}

/**
 * A Mac copy opened from the download window or the Downloads folder is gone
 * after a restart and cannot update itself: say so at every start until it is
 * moved into Applications.
 */
async function warnIfTemporaryPlace() {
  if (!(await invoke<boolean>("mac_temporary_place").catch(() => false))) return;
  const show = await confirmAction({
    title: "Move HORMACHUELOS into Applications",
    message:
      "This copy runs from the download window or the Downloads folder. Your Mac takes it away at the next restart, and it cannot update itself or keep its permissions. Quit it, drag HORMACHUELOS into the Applications folder, and open it from there. Your chats and settings stay.",
    confirmLabel: "Show me how",
    cancelLabel: "Later",
    tone: "primary",
  });
  if (show) void invoke("open_external", { url: MAC_PAGE }).catch(() => {});
}

/**
 * Settings → About → "Check for updates": ask now, past the usual floor. The
 * waiting version (which also lights the header's Update pill), or null when
 * this copy is the newest. A failure throws, so the button can say so.
 */
export async function checkForUpdatesNow(): Promise<string | null> {
  if (import.meta.env.DEV) return null;
  lastCheckMs = Date.now();
  const update = await check();
  if (!update) return null;
  pendingUpdate = update;
  onFound?.(update.version);
  return update.version;
}

/** Open the update card; this is what the header's Update pill does. */
export function requestUpdatePrompt() {
  // Mid-download the card was hidden on purpose; the pill shows the progress.
  if (promptVisible || updatingInPlace || !pendingUpdate) return;
  promptVisible = true;
  showPrompt(pendingUpdate);
}

/** How an update in place goes, for the card and the header's pill. */
export type InPlaceState =
  | { kind: "progress"; percent: number | null }
  | { kind: "installing" }
  | { kind: "failed" }
  /** This copy cannot replace itself (the Linux .deb, a Mac outside Applications). */
  | { kind: "manual" };

let updatingInPlace = false;

/**
 * "Update and restart" on the card: download, reporting 0-100%, then install
 * and restart on the new version by itself.
 */
function updateInPlace(onCardState: (state: InPlaceState) => void): void {
  const update = pendingUpdate;
  if (!update || updatingInPlace) return;
  updatingInPlace = true;
  const onState = (state: InPlaceState) => {
    onCardState(state);
    onUpdateState?.(state);
  };
  void (async () => {
    const selfInstall = await invoke<boolean>("update_self_install").catch(() => true);
    if (!selfInstall) {
      updatingInPlace = false;
      onState({ kind: "manual" });
      return;
    }
    let downloaded = 0;
    let total = 0;
    const report = () =>
      onState({ kind: "progress", percent: total > 0 ? Math.min(100, Math.floor((downloaded / total) * 100)) : null });
    try {
      // The copy that comes back after the installer opens its window
      // instead of arriving hidden (see `run` in showPrompt).
      await invoke("update_starting").catch(() => {});
      onState({ kind: "progress", percent: 0 });
      await update.download((event) => {
        if (event.event === "Started") total = event.data.contentLength ?? 0;
        else if (event.event === "Progress") downloaded += event.data.chunkLength;
        report();
      });
      onState({ kind: "installing" });
      // Every other copy closes first, or it would lock the program file.
      await invoke("prepare_update_install").catch(() => 0);
      await update.install();
      // Only reached where the installer does not reopen the app itself.
      await relaunch();
    } catch {
      updatingInPlace = false;
      onState({ kind: "failed" });
    }
  })();
}

async function checkForUpdate() {
  if (checking || promptVisible) return;
  if (Date.now() - lastCheckMs < RECHECK_FLOOR_MS) return;
  checking = true;
  lastCheckMs = Date.now();
  try {
    const update = await check();
    if (!update) return;
    pendingUpdate = update;
    // The pill in the header now carries the version; nothing opens by
    // itself. Clicks on the pill come back through requestUpdatePrompt.
    onFound?.(update.version);
  } catch {
    // Offline, or the server is unreachable. The next check tries again and
    // the user keeps working in the meantime.
  } finally {
    checking = false;
  }
}

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, text: string): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.textContent = text;
  return node;
}


/** A picture or clip the publisher attached to this version. */
interface UpdateMedia {
  type: "image" | "video";
  url: string;
}

/** Where attached media may come from: the site that hosts the update feed. */
const MEDIA_HOSTS = new Set(["hormachuelos.com", "www.hormachuelos.com", "hormachuelos.vercel.app"]);

/** A card has room for a few, not a gallery. */
const MAX_MEDIA = 4;

/**
 * The media `latest.json` carries beside the notes (`publish-app.ps1` writes
 * it). Anything not an https address on the site's own hosts is dropped, so a
 * feed can never make the card load from elsewhere.
 */
function updateMedia(update: Update): UpdateMedia[] {
  const raw = (update.rawJson as { media?: unknown }).media;
  if (!Array.isArray(raw)) return [];
  const media: UpdateMedia[] = [];
  for (const item of raw) {
    const type = (item as { type?: unknown })?.type;
    const url = (item as { url?: unknown })?.url;
    if ((type !== "image" && type !== "video") || typeof url !== "string") continue;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || !MEDIA_HOSTS.has(parsed.hostname)) continue;
    } catch {
      continue;
    }
    media.push({ type, url });
    if (media.length >= MAX_MEDIA) break;
  }
  return media;
}

/** The attached pictures and clips, in the order the publisher listed them. */
function mediaBox(media: UpdateMedia[]): HTMLElement {
  const box = el("div", "update-media");
  for (const item of media) {
    if (item.type === "image") {
      const image = document.createElement("img");
      image.src = item.url;
      image.alt = "";
      image.decoding = "async";
      // A picture that cannot load leaves no broken frame behind.
      image.addEventListener("error", () => image.remove());
      box.appendChild(image);
    } else {
      const video = document.createElement("video");
      video.src = item.url;
      video.controls = true;
      video.muted = true;
      video.autoplay = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = "metadata";
      video.addEventListener("error", () => video.remove());
      box.appendChild(video);
    }
  }
  return box;
}

/** The publisher's notes for this version, one bullet per line. */
function updateNotes(update: Update): string[] {
  return (update.body ?? "")
    .split("\n")
    .map((line) => line.trim().replace(/^[-*•]\s*/, ""))
    .filter((line) => line.length > 0);
}

/**
 * One note as the card shows it: "New: talk instead of typing - press and
 * hold..." becomes a "New" tag, a bold headline and the detail under it. A
 * line without a tag or a " - " stays whole as the headline.
 */
function noteItem(line: string): HTMLElement {
  const item = document.createElement("li");
  item.className = "update-note";
  const tagged = /^(new|fix(?:ed)?|improved?|better|changed?|faster)\s*:\s*/i.exec(line);
  const rest = tagged ? line.slice(tagged[0].length) : line;
  if (tagged) {
    const word = tagged[1].toLowerCase();
    const kind = word.startsWith("new") ? "new" : word.startsWith("fix") ? "fix" : "better";
    const tag = el("span", `update-tag ${kind}`, tagged[1].charAt(0).toUpperCase() + tagged[1].slice(1));
    item.appendChild(tag);
  }
  const text = el("div", "update-note-text");
  const split = rest.indexOf(" - ");
  const head = split > 0 ? rest.slice(0, split) : rest;
  const detail = split > 0 ? rest.slice(split + 3) : "";
  text.appendChild(withSiteLinks(el("strong", "update-note-head"), head.charAt(0).toUpperCase() + head.slice(1)));
  if (detail) text.appendChild(withSiteLinks(el("span", "update-note-detail"), detail.charAt(0).toUpperCase() + detail.slice(1)));
  item.appendChild(text);
  return item;
}

/** Our own pages in a note ("hormachuelos.com/status"); nothing else becomes a link. */
const SITE_LINK = /\b(?:https:\/\/)?hormachuelos\.com(?:\/[\w\-./]*[\w/])?/g;

/** Fills `node` with `text`, each hormachuelos.com address a link that opens in the browser. */
function withSiteLinks(node: HTMLElement, text: string): HTMLElement {
  let at = 0;
  for (const match of text.matchAll(SITE_LINK)) {
    const index = match.index ?? 0;
    const url = match[0].startsWith("https://") ? match[0] : `https://${match[0]}`;
    const link = el("a", "update-note-link", match[0]);
    link.setAttribute("href", url);
    link.addEventListener("click", (event) => {
      event.preventDefault();
      void invoke("open_external", { url }).catch(() => {});
    });
    node.append(text.slice(at, index), link);
    at = index + match[0].length;
  }
  node.append(text.slice(at));
  return node;
}

/**
 * The update card: what the new version brings first, then one button that
 * downloads it, installs it and restarts the app. The download runs inside
 * the card (a bar and the percent); "Hide" leaves it running and the header's
 * pill keeps counting.
 */
function showPrompt(update: Update) {
  const overlay = el("div", "update-gate");
  const card = el("div", "update-card");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-labelledby", "update-title");

  const hero = el("div", "update-hero");
  const title = el("h1", "update-title", `HORMACHUELOS ${update.version}`);
  title.id = "update-title";
  hero.append(
    el("p", "update-kicker", "Update available"),
    title,
    el("p", "update-versions", `You have version ${update.currentVersion}`)
  );
  card.append(hero);

  const body = el("div", "update-body");
  const media = updateMedia(update);
  if (media.length > 0) {
    card.classList.add("has-media");
    body.appendChild(mediaBox(media));
  }
  const notes = updateNotes(update);
  if (notes.length > 0) {
    const notesBox = el("div", "update-notes");
    notesBox.appendChild(el("p", "update-notes-head", "What's new"));
    const list = document.createElement("ul");
    for (const line of notes) list.appendChild(noteItem(line));
    notesBox.appendChild(list);
    body.appendChild(notesBox);
  }
  if (body.childElementCount > 0) card.appendChild(body);

  const foot = el("div", "update-foot");
  const hint = el("p", "update-hint", "The app restarts to finish. Your chats and settings stay.");
  // A Linux copy installed from the .deb, or a Mac copy outside Applications,
  // cannot replace itself (see `update_self_install`): it gets the new package
  // instead of a download that would fail at the very end.
  const manual = el("p", "update-hint", isLinux() ? LINUX_PACKAGE_HINT : MAC_PLACE_HINT);
  manual.hidden = true;
  const progress = el("div", "update-progress");
  progress.hidden = true;
  const track = el("div", "update-track");
  const fill = el("div", "update-fill");
  track.appendChild(fill);
  const progressText = el("p", "update-percent", "Downloading...");
  progress.append(track, progressText);
  const actions = el("div", "update-actions");
  const laterBtn = button("update-later", "Later");
  const updateBtn = button("update-btn", "Update and restart");
  const getNew = button("update-btn", "Download the new version");
  getNew.hidden = true;
  actions.append(laterBtn, updateBtn, getNew);
  foot.append(hint, manual, progress, actions);
  card.appendChild(foot);
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  updateBtn.focus();

  let installing = false;
  const close = () => {
    promptVisible = false;
    overlay.remove();
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || installing) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  document.addEventListener("keydown", onKey, true);

  const offerPackage = () => {
    hint.hidden = true;
    progress.hidden = true;
    manual.hidden = false;
    updateBtn.hidden = true;
    getNew.hidden = false;
    laterBtn.textContent = "Later";
    laterBtn.hidden = false;
  };
  getNew.addEventListener("click", () => {
    void invoke("open_external", { url: isLinux() ? LINUX_PAGE : MAC_PAGE }).catch(() => {});
  });
  void invoke<boolean>("update_self_install")
    .catch(() => true)
    .then((selfInstall) => {
      if (!selfInstall) offerPackage();
    });

  const start = () => {
    hint.hidden = true;
    progress.hidden = false;
    updateBtn.hidden = true;
    laterBtn.textContent = "Hide";
    track.classList.remove("indeterminate");
    fill.style.transform = "scaleX(0)";
    progressText.textContent = "Downloading...";
    updateInPlace((state) => {
      if (state.kind === "progress") {
        track.classList.toggle("indeterminate", state.percent === null);
        // No content length: the CSS segment stands in for a percentage.
        fill.style.transform = state.percent === null ? "" : `scaleX(${state.percent / 100})`;
        progressText.textContent = state.percent === null ? "Downloading..." : `Downloading... ${state.percent}%`;
      } else if (state.kind === "installing") {
        installing = true;
        track.classList.remove("indeterminate");
        fill.style.transform = "scaleX(1)";
        progressText.textContent = "Installing - HORMACHUELOS reopens by itself.";
        laterBtn.hidden = true;
      } else if (state.kind === "manual") {
        offerPackage();
      } else {
        // An install that failed lets go of the card too (Esc and Later work again).
        progressText.textContent = installing
          ? "The update downloaded but could not install. Close the app, then try again."
          : "The download did not finish. Check your connection, then try again.";
        installing = false;
        updateBtn.textContent = "Try again";
        updateBtn.hidden = false;
        laterBtn.textContent = "Later";
        laterBtn.hidden = false;
      }
    });
  };

  updateBtn.addEventListener("click", start);
  // Nothing reopens the card on its own; the header's pill stays one click
  // away until the update is installed.
  laterBtn.addEventListener("click", close);
}
