// When a Bridge chat changes agent, the new agent has never seen the chat.
// Its first message carries the conversation so far, newest kept first when
// it is long, so it carries on instead of starting blank.

/** One saved chat message, as the transcript stores it. */
export interface HandoffMessage {
  role: string;
  text?: string;
  segments?: Array<{ kind: string; text?: string }>;
}

/** What a message said: the typed words, or a reply's text (not its tools or thinking). */
export function messageText(message: HandoffMessage): string {
  if (message.role === "assistant") {
    const parts = (message.segments ?? [])
      .filter((segment) => segment.kind === "text" && segment.text?.trim())
      .map((segment) => segment.text!.trim());
    if (parts.length) return parts.join("\n\n");
  }
  return (message.text ?? "").trim();
}

/** Whether the chat has anything said in it yet. */
export function hasConversation(messages: HandoffMessage[]): boolean {
  return messages.some((message) => (message.role === "user" || message.role === "assistant") && messageText(message));
}

const clip = (text: string, most: number) => (text.length > most ? `${text.slice(0, most)} [...]` : text);

/** The new agent's first prompt: the conversation so far, then the new message. */
export function handoffPrompt(
  messages: HandoffMessage[],
  from: string,
  next: string,
  budget = 12000,
  perMessage = 2000
): string {
  const lines = messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .map((message) => ({ who: message.role === "user" ? "User" : "Agent", text: messageText(message) }))
    .filter((line) => line.text)
    .map((line) => `${line.who}: ${clip(line.text, perMessage)}`);
  const kept: string[] = [];
  let used = 0;
  for (let index = lines.length - 1; index >= 0; index--) {
    if (used + lines[index].length > budget && kept.length) break;
    kept.unshift(lines[index]);
    used += lines[index].length;
  }
  const cut = kept.length < lines.length ? "(Earlier messages left out.)\n\n" : "";
  return [
    `You are taking over this chat from another coding agent (${from}). The conversation so far, oldest first:`,
    "",
    "<conversation>",
    `${cut}${kept.join("\n\n")}`,
    "</conversation>",
    "",
    "Carry on from there. The user's new message:",
    "",
    next
  ].join("\n");
}
