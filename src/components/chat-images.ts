import { api, mediaUrl } from "../ipc";
import { attachImageActions } from "./image-viewer";

/** Files already allowed this session, so a repaint mid-reply asks once.
 *  Keyed by folder and path: the same relative path names another file in
 *  another chat's project. */
const allowed = new Map<string, string>();

function showMissing(holder: HTMLElement, written: string, reason: string) {
  holder.dataset["state"] = "missing";
  const label = document.createElement("span");
  label.className = "reply-picture-label";
  label.textContent = `Picture not shown (${reason}): ${written}`;
  holder.replaceChildren(label);
}

function showPicture(holder: HTMLElement, path: string) {
  const picture = document.createElement("img");
  picture.src = mediaUrl(path);
  picture.alt = holder.title;
  picture.decoding = "async";
  picture.loading = "lazy";
  // The same full-window viewer and right-click Copy / Save as every other
  // chat picture: lifting the height cap did nothing for a wide picture.
  attachImageActions(picture, path);
  picture.addEventListener("error", () => showMissing(holder, holder.dataset["imageSrc"] ?? path, "could not be opened"));
  holder.dataset["state"] = "shown";
  holder.replaceChildren(picture);
}

/** One spelling for a Windows path: no `\\?\` prefix, backslashes, any case. */
function samePath(path: string): string {
  return path.replace(/^\\\\\?\\/, "").replace(/\//g, "\\").toLowerCase();
}

/**
 * A picture the AI made in this same reply is already on screen in its
 * "Generated an image" block, with Select & edit; the reply naming that file
 * again would only show it twice, so the copy in the words is dropped.
 */
function placePicture(holder: HTMLElement, path: string) {
  const made = holder.closest(".msg")?.querySelectorAll<HTMLElement>(".image-block.made[data-path]") ?? [];
  const wanted = samePath(path);
  if (!Array.from(made).some((block) => samePath(block.dataset["path"] ?? "") === wanted)) {
    showPicture(holder, path);
    return;
  }
  holder.dataset["state"] = "repeat";
  const line = holder.parentElement;
  holder.remove();
  if (line?.tagName === "P" && !line.textContent?.trim() && !line.querySelector("img, .reply-picture")) line.remove();
}

/**
 * Put in every picture under `root` that is not shown yet. `project` is the
 * chat's own folder, where a relative path is read (null: the workspace folder).
 */
export function showImages(root: ParentNode, project: string | null) {
  for (const holder of Array.from(root.querySelectorAll<HTMLElement>(".reply-picture[data-image-src]:not([data-state])"))) {
    const written = holder.dataset["imageSrc"] ?? "";
    const key = `${project ?? ""}\u0000${written}`;
    const known = allowed.get(key);
    if (known) {
      placePicture(holder, known);
      continue;
    }
    holder.dataset["state"] = "loading";
    api
      .showImage(written, project)
      .then((path) => {
        // Only a found file is remembered: a missing one may be written later.
        allowed.set(key, path);
        placePicture(holder, path);
      })
      .catch((error: unknown) => showMissing(holder, written, String(error)));
  }
}
