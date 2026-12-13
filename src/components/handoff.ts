/**
 * Chat <-> CLI handoff: the text that carries a conversation from one side to
 * the other. Pure functions, so they are tested without the app around them.
 */

/** What this needs from a chat message (chat.ts ChatMessageView). */
export interface HandoffMessage {
  role: string;
  text: string;
  compaction?: { summary: string };
}

/**
 * A chat as Markdown for the CLI to read: title, project, then each turn.
 * A compacted chat starts from its summary. Empty when there is nothing to
 * hand over (no user or assistant words yet).
 */
export function chatHandoff(title: string, project: string | null, messages: HandoffMessage[]): string {
  const turns: string[] = [];
  for (const message of messages) {
    if (message.compaction?.summary) {
      turns.push(`## Earlier in this chat (summary)\n\n${message.compaction.summary.trim()}`);
      continue;
    }
    const text = message.text.trim();
    if (!text) continue;
    if (message.role === "user") turns.push(`## You\n\n${text}`);
    else if (message.role === "assistant") turns.push(`## HORMACHUELOS\n\n${text}`);
  }
  if (!turns.some((turn) => turn.startsWith("## You") || turn.startsWith("## HORMACHUELOS"))) return "";
  const head = [`# ${title.trim() || "Chat"}`, project ? `Project: ${project}` : "", "Handed over from the HORMACHUELOS chat."]
    .filter(Boolean)
    .join("\n\n");
  return `${head}\n\n${turns.join("\n\n")}\n`;
}

/** UTF-8 text as base64, in chunks so a long transcript never overflows the call stack. */
export function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}
