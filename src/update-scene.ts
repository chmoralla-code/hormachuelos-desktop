import "./update-scene.css";

/**
 * The update, once the client says yes: the whole window turns into one calm
 * scene in the app's own colours - the old and new version, a live bar with
 * speed and time left, the three steps (download, install, reopen) and the
 * notes of the new version cycling underneath. The installer itself runs
 * silently (tauri.conf.json `installMode: quiet`), so this scene is the whole
 * experience until the app opens again on the new version.
 */
export interface UpdateScene {
  progress(downloaded: number, total: number): void;
  installing(): void;
  /** A failure offers the retry and a way back to the app. */
  failed(message: string, onRetry: () => void, onLater: () => void): void;
  remove(): void;
}

type Step = "download" | "install" | "reopen";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function mb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
}

function timeLeft(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s left`;
  return `${Math.round(seconds / 60)} min left`;
}

export function openUpdateScene(fromVersion: string, toVersion: string, notes: string[]): UpdateScene {
  const scene = el("div", "upd-scene");
  scene.setAttribute("role", "dialog");
  scene.setAttribute("aria-live", "polite");
  scene.appendChild(el("div", "upd-glow"));

  const stage = el("div", "upd-stage");
  const mark = el("div", "upd-mark");
  mark.append(el("span", "upd-mark-letter", "H"), el("span", "upd-mark-bar"));
  const ring = el("div", "upd-ring");
  ring.appendChild(mark);

  const title = el("h1", "upd-title", "Updating HORMACHUELOS");
  const versions = el("div", "upd-versions");
  versions.append(
    el("span", "upd-chip old", `v${fromVersion}`),
    el("span", "upd-arrow", "→"),
    el("span", "upd-chip new", `v${toVersion}`)
  );

  const percent = el("div", "upd-percent", "0%");
  const track = el("div", "upd-track");
  const fill = el("div", "upd-fill");
  track.appendChild(fill);
  const detail = el("p", "upd-detail", "Starting the download...");

  const steps = el("ol", "upd-steps");
  const stepEls = new Map<Step, HTMLLIElement>();
  for (const [key, label] of [
    ["download", "Download"],
    ["install", "Install"],
    ["reopen", "Reopen"]
  ] as [Step, string][]) {
    const item = el("li", "upd-step", label);
    stepEls.set(key, item);
    steps.appendChild(item);
  }

  const tip = el("p", "upd-tip");
  const retry = el("button", "upd-retry", "Try again");
  retry.type = "button";
  const later = el("button", "upd-later", "Not now");
  later.type = "button";
  const failActions = el("div", "upd-actions");
  failActions.append(retry, later);
  failActions.hidden = true;

  stage.append(ring, title, versions, percent, track, detail, steps, tip, failActions);
  scene.appendChild(stage);
  document.body.appendChild(scene);
  requestAnimationFrame(() => scene.classList.add("in"));

  const setStep = (current: Step) => {
    const order: Step[] = ["download", "install", "reopen"];
    const at = order.indexOf(current);
    order.forEach((key, index) => {
      const item = stepEls.get(key)!;
      item.classList.toggle("done", index < at);
      item.classList.toggle("now", index === at);
    });
  };
  setStep("download");

  // The new version's notes take turns under the bar while it works.
  let tipIndex = 0;
  const lines = notes.filter((line) => line.trim());
  const showTip = () => {
    if (lines.length === 0) return;
    tip.classList.remove("show");
    window.setTimeout(() => {
      tip.textContent = `New: ${lines[tipIndex % lines.length]}`;
      tip.classList.add("show");
      tipIndex += 1;
    }, 250);
  };
  showTip();
  const tipTimer = lines.length > 1 ? window.setInterval(showTip, 4200) : undefined;

  // Speed is smoothed over the last few seconds, so "time left" does not jump.
  let lastBytes = 0;
  let lastAt = performance.now();
  let speed = 0;

  return {
    progress(downloaded, total) {
      const now = performance.now();
      const span = (now - lastAt) / 1000;
      if (span >= 0.4) {
        const instant = (downloaded - lastBytes) / span;
        speed = speed === 0 ? instant : speed * 0.7 + instant * 0.3;
        lastBytes = downloaded;
        lastAt = now;
      }
      if (total > 0) {
        const fraction = Math.min(1, downloaded / total);
        fill.style.transform = `scaleX(${fraction})`;
        track.classList.remove("indeterminate");
        percent.textContent = `${Math.round(fraction * 100)}%`;
        const left = speed > 0 ? timeLeft((total - downloaded) / speed) : "";
        detail.textContent = [`${mb(downloaded)} of ${mb(total)}`, left].filter(Boolean).join(" · ");
      } else {
        track.classList.add("indeterminate");
        percent.textContent = mb(downloaded);
        detail.textContent = "Downloading the new version...";
      }
    },
    installing() {
      setStep("install");
      fill.style.transform = "scaleX(1)";
      track.classList.remove("indeterminate");
      percent.textContent = "100%";
      detail.textContent = "Installing - HORMACHUELOS closes and reopens by itself in a few seconds.";
      scene.classList.add("installing");
    },
    failed(message, onRetry, onLater) {
      scene.classList.remove("installing");
      scene.classList.add("failed");
      title.textContent = "The update did not finish";
      detail.textContent = message;
      percent.textContent = "";
      fill.style.transform = "scaleX(0)";
      failActions.hidden = false;
      later.onclick = () => onLater();
      retry.onclick = () => {
        failActions.hidden = true;
        scene.classList.remove("failed");
        title.textContent = "Updating HORMACHUELOS";
        lastBytes = 0;
        lastAt = performance.now();
        speed = 0;
        setStep("download");
        onRetry();
      };
    },
    remove() {
      if (tipTimer !== undefined) window.clearInterval(tipTimer);
      scene.remove();
    }
  };
}

/** Where the version the app last ran is kept, to greet a fresh update once. */
const LAST_VERSION_KEY = "hm-last-version";

/**
 * After an update the app opens on the new version: say so once, quietly, so
 * the client sees the update landed. A first install says nothing.
 */
export function greetAfterUpdate(version: string) {
  let previous: string | null = null;
  try {
    previous = localStorage.getItem(LAST_VERSION_KEY);
    localStorage.setItem(LAST_VERSION_KEY, version);
  } catch {
    return;
  }
  if (!previous || previous === version) return;
  const toast = el("div", "upd-landed");
  const check = el("span", "upd-landed-check", "✓");
  const text = el("span", "upd-landed-text");
  text.append(el("strong", "", `Updated to v${version}`), el("span", "", " - you're on the newest HORMACHUELOS."));
  toast.append(check, text);
  document.body.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add("in"));
  window.setTimeout(() => {
    toast.classList.remove("in");
    window.setTimeout(() => toast.remove(), 500);
  }, 5200);
}
