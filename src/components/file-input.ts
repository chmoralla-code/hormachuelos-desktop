/**
 * Reading files the user pastes or drops into the page: where they really are
 * on disk (folders included), or a name for bytes that have no path. Shared by
 * the chatbox (chat.ts) and the question card's typed answer (ask-questions.ts).
 */

import { listen } from "@tauri-apps/api/event";
import { api } from "../ipc";
import { isFolderReadError, type DroppedItem } from "./drop-routing";
import { showToast } from "./toast";

/** Base64 without blowing the argument limit on large buffers. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

const MIME_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "application/pdf": "pdf",
  "text/plain": "txt"
};

export function pasteName(file: File): string {
  const ext = MIME_EXTENSIONS[file.type] ?? "";
  const hasExtension = /\.[a-z0-9]{1,8}$/i.test(file.name ?? "");
  if (file.name && hasExtension) return file.name;
  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .slice(0, 19);
  const base = file.name ? file.name.replace(/\.[a-z0-9]{1,8}$/i, "") : "pasted";
  const suffix = ext || "bin";
  return `${base || "pasted"}-${stamp}.${suffix}`;
}

/**
 * Where dropped or pasted files really are, from WebView2 through the app
 * (src-tauri/src/drop_paths.rs), or null where the web view cannot say.
 */
export function droppedPaths(files: File[]): Promise<DroppedItem[] | null> {
  type Webview = { postMessageWithAdditionalObjects?: (message: unknown, objects: ArrayLike<unknown>) => void };
  const webview = (window as unknown as { chrome?: { webview?: Webview } }).chrome?.webview;
  const post = webview?.postMessageWithAdditionalObjects;
  if (!webview || typeof post !== "function") return Promise.resolve(null);
  const token = `drop-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise((resolve) => {
    let done = false;
    let stop: (() => void) | null = null;
    const finish = (items: DroppedItem[] | null) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      stop?.();
      resolve(items);
    };
    const timer = window.setTimeout(() => finish(null), 3000);
    listen<{ token: string; items: DroppedItem[] }>("dropped-paths", ({ payload }) => {
      if (payload.token === token) finish(payload.items);
    })
      .then((unlisten) => {
        stop = unlisten;
        if (done) return unlisten();
        try {
          post.call(webview, { hmDrop: token }, files);
        } catch {
          finish(null);
        }
      })
      .catch(() => finish(null));
  });
}

/**
 * Where each pasted or dropped file is on disk, folders included: its real
 * path when the web view or the app can tell, otherwise the bytes are stored
 * as a new file (a screenshot, a picture copied in a browser). Files that
 * could not be read are left out and named in a toast.
 */
export async function filesOnDisk(files: File[]): Promise<DroppedItem[]> {
  const paths = files
    .map((file) => (file as File & { path?: string }).path)
    .filter((path): path is string => Boolean(path));
  if (paths.length === files.length && paths.length > 0) return paths.map((path) => ({ path, folder: false }));
  const found = files.length > 0 ? await droppedPaths(files) : null;
  if (found && found.length === files.length) return found;
  const items: DroppedItem[] = [];
  for (const file of files) {
    // Bytes go through the page, which only suits modest sizes.
    if (file.size > 48 * 1024 * 1024) {
      showToast(`${file.name || "That file"} is too large to add this way - use the paperclip button`, true);
      continue;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const info = await api.saveAttachment(pasteName(file), bytesToBase64(bytes));
      items.push({ path: info.path, folder: false });
    } catch (error) {
      const name = file.name || "that file";
      showToast(
        isFolderReadError(error) ? `${name} is a folder - type or paste its path to share it` : `Could not add ${name}: ${error}`,
        true
      );
    }
  }
  return items;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|heic|avif|tiff?)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|mkv|avi|m4v)$/i;
const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|flac|aac)$/i;

/** What a path on disk holds, from its name: folder, image, video, audio or file. */
export function pathKind(item: DroppedItem): "folder" | "image" | "video" | "audio" | "file" {
  if (item.folder) return "folder";
  if (IMAGE_EXT.test(item.path)) return "image";
  if (VIDEO_EXT.test(item.path)) return "video";
  if (AUDIO_EXT.test(item.path)) return "audio";
  return "file";
}
