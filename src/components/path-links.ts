import { api } from "../ipc";
import { showRichMenu } from "./rich-menu";
import { showToast } from "./toast";
import "./path-links.css";

/**
 * File and folder paths in the AI's replies (markdown.ts marks them
 * `code.path-link`): a click shows the file in File Explorer, a right-click
 * offers "Open in File Explorer" and "Copy path". A relative path is read from
 * the folder of the chat it is in, the way the AI writes it - the workspace
 * folder for a chat without a project - then from the open project.
 */

const IS_WINDOWS = navigator.userAgent.includes("Windows");
const OPEN_LABEL = IS_WINDOWS ? "Open in File Explorer" : "Show in folder";

function linkAt(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLElement>(".assistant-text code.path-link");
}

/** Each chat's own folder, by the chat's element. */
const chatFolders = new WeakMap<Element, () => string | null>();

/** Read relative paths in replies under `node` from `folder()` (null: the workspace folder). */
export function setPathFolder(node: Element, folder: () => string | null) {
  chatFolders.set(node, folder);
}

/** The folder of the chat a link is in, asked at click time: a moved project moves its chats. */
function folderOf(link: HTMLElement): string | null {
  for (let node: Element | null = link; node; node = node.parentElement) {
    const folder = chatFolders.get(node);
    if (folder) return folder();
  }
  return null;
}

function writtenPath(link: HTMLElement): string {
  return link.dataset.path ?? link.textContent ?? "";
}

async function openInFolder(written: string, folder: string | null) {
  try {
    await api.showPathInFolder(written, folder);
  } catch {
    showToast("That file or folder isn't on this PC (it may have moved or been deleted).", true);
  }
}

async function copyPath(written: string, folder: string | null) {
  // The full path when it is found here, so it pastes anywhere; as written otherwise.
  const target = await api.pathTarget(written, folder).catch(() => null);
  try {
    await navigator.clipboard.writeText(target?.path ?? written);
    showToast("Path copied");
  } catch {
    showToast("Couldn't copy the path", true);
  }
}

/** Start answering clicks on paths in replies. Call once. */
export function installPathLinks() {
  document.addEventListener("click", (event) => {
    const link = linkAt(event.target);
    if (!link || event.button !== 0) return;
    // Selecting part of the path to copy it is not a click on the link.
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && link.contains(selection.anchorNode)) return;
    event.preventDefault();
    void openInFolder(writtenPath(link), folderOf(link));
  });

  document.addEventListener("keydown", (event) => {
    const link = linkAt(event.target);
    if (!link || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    void openInFolder(writtenPath(link), folderOf(link));
  });

  document.addEventListener("contextmenu", (event) => {
    const link = linkAt(event.target);
    if (!link) return;
    event.preventDefault();
    const written = writtenPath(link);
    const folder = folderOf(link);
    showRichMenu(
      event.clientX,
      event.clientY,
      [
        { label: OPEN_LABEL, icon: "folder", run: () => void openInFolder(written, folder) },
        { label: "Copy path", icon: "copy", run: () => void copyPath(written, folder) },
      ],
      "Path"
    );
  });
}
