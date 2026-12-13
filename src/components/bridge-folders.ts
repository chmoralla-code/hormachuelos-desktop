/** The Bridge chat list's project folders. */
import type { ThreadMeta } from "../ipc";

/** A folder's own name: the last part of its path ("C:\\Projects\\site" -> "site"). */
export function folderName(path: string): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
}

/** Normalized folder key so Windows case/trailing-slash differences map to the same group. */
export function folderKey(path: string): string {
  return path.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
}

/**
 * Bridge chats by the project folder they work in, folders in the order their
 * first chat comes (pinned, then newest). Chats with no folder stay loose.
 * Windows paths match whatever their case or slashes.
 */
export function byFolder(chats: ThreadMeta[]): { folders: Array<{ path: string; chats: ThreadMeta[] }>; loose: ThreadMeta[] } {
  const folders = new Map<string, { path: string; chats: ThreadMeta[] }>();
  const loose: ThreadMeta[] = [];
  for (const chat of chats) {
    if (!chat.folder) {
      loose.push(chat);
      continue;
    }
    const same = folderKey(chat.folder);
    const folder = folders.get(same) ?? { path: chat.folder, chats: [] };
    folder.chats.push(chat);
    folders.set(same, folder);
  }
  return { folders: [...folders.values()], loose };
}
