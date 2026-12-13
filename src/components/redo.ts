/**
 * Where "Redo" cuts a chat for the reply at `at`: the index of the question
 * that reply answered, or null when the reply isn't the chat's last word or
 * no question comes before it. Everything from that question on leaves the
 * chat, and the question is sent again.
 */
export function redoFrom(messages: readonly { role: string }[], at: number): number | null {
  if (at < 0 || at !== messages.length - 1 || messages[at].role !== "assistant") return null;
  for (let index = at - 1; index >= 0; index -= 1) if (messages[index].role === "user") return index;
  return null;
}
