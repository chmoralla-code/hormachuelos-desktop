/** A dropped or pasted item where it really is, as the app found it (src-tauri/src/drop_paths.rs). */
export interface DroppedItem {
  path: string;
  folder: boolean;
}

/** Files are attached from disk; a folder cannot be, so it goes into the message as its path. */
export function routeDropped(items: DroppedItem[]): { files: string[]; folders: string[] } {
  return {
    files: items.filter((item) => !item.folder).map((item) => item.path),
    folders: items.filter((item) => item.folder).map((item) => item.path)
  };
}

/** The folders' paths as words for the message box, each quoted when it has a space. */
export function folderWords(folders: string[]): string {
  return folders.map((path) => (/\s/.test(path) ? `"${path}"` : path)).join(" ");
}

/**
 * Whether reading a dropped item's bytes failed the way a folder does: the
 * page gets a folder as an empty file, and reading it throws NotFoundError
 * (NotReadableError on some systems).
 */
export function isFolderReadError(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "NotFoundError" || name === "NotReadableError";
}
