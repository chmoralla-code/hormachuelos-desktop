// Phone control's extras: the computer's clipboard both ways, and a file from
// the phone saved into Downloads. phone-control.ts hands each checked request
// here with a way to answer the phone sealed, so clipboard text never crosses
// the account's shared channel in the clear.
//
// The clipboard goes through Rust: the webview's own clipboard needs this
// window in front, and while a phone steers, some other window usually is.

import { cloud } from "./cloud";
import { api } from "./ipc";
import { downloadRemoteFile } from "./remote";
import { FILE_LIMIT, clipReply, filePathFor, type ControlExtra, type ControlReply } from "./phone-control-rules";

const fail = (error: unknown) => String(error instanceof Error ? error.message : error);

/**
 * One request. Clipboard work is awaited, so a paste the phone sends right
 * after a "clip-set" finds the new text; a file is not, so a slow download
 * never holds up the taps behind it.
 */
export async function handleExtra(
  extra: ControlExtra,
  desk: string,
  reply: (message: ControlReply) => Promise<void>
): Promise<void> {
  switch (extra.kind) {
    case "clip-set":
      await api.phoneClipSet(extra.text).catch(() => undefined);
      return;
    case "clip-get": {
      const text = await api.phoneClipGet().catch(() => "");
      await reply(clipReply(text));
      return;
    }
    case "file":
      void saveFile(extra, desk).then(reply);
      return;
  }
}

async function saveFile(
  file: Extract<ControlExtra, { kind: "file" }>,
  desk: string
): Promise<ControlReply> {
  if (!filePathFor(file.path, desk)) return { kind: "file-saved", name: file.name, ok: false, error: "That file was not sent to this computer." };
  try {
    const data = await downloadRemoteFile(file.path);
    // base64 is 4 characters for every 3 bytes.
    if ((data.length / 4) * 3 > FILE_LIMIT + 3) throw new Error("That file is bigger than 20 MB.");
    const name = await api.phoneSaveDownload(file.name, data);
    // The cloud copy was only a hand-over; the sweep would take it within a month anyway.
    void cloud.storage.from("remote-files").remove([file.path]).catch(() => undefined);
    return { kind: "file-saved", name, ok: true };
  } catch (error) {
    return { kind: "file-saved", name: file.name, ok: false, error: fail(error) || "The file could not be saved." };
  }
}
