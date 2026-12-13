/** One starter card on a blank Chat screen: fills the box and optionally turns on a helpful tool. */
export interface ChatIdea {
  label: string;
  hint: string;
  icon: "book" | "file" | "edit" | "table" | "image" | "globe";
  prompt: string;
  /** Turns Research Mode on when tapped. */
  research?: boolean;
  /** Opens the side-by-side Document Editor when tapped. */
  openDoc?: boolean;
  /** Also opens the file picker: the request is about a file. */
  pickFile?: boolean;
}

/** Starter cards shown on a blank Chat screen so non-coders can discover what Chat Mode can do right away. */
export const CHAT_IDEAS: ChatIdea[] = [
  {
    label: "Write a Research report",
    hint: "Cited report with APA, MLA, Chicago, or IEEE",
    icon: "book",
    prompt: "Write a research report about ",
    research: true
  },
  {
    label: "Summarize a file",
    hint: "Read PDFs, scanned pages, Word, Excel, or slides",
    icon: "file",
    prompt: "Summarize this file in plain words.",
    pickFile: true
  },
  {
    label: "Draft a document",
    hint: "Write an essay, email, or resume side by side",
    icon: "edit",
    prompt: "Help me write ",
    openDoc: true
  },
  {
    label: "Slides or spreadsheet",
    hint: "Create a PowerPoint deck or Excel table",
    icon: "table",
    prompt: "Create a PowerPoint presentation or Excel table for "
  },
  {
    label: "Make a picture",
    hint: "Generate an image, poster, or illustration",
    icon: "image",
    prompt: "Make a picture of "
  },
  {
    label: "Search the web",
    hint: "Look up fresh news, facts, or comparisons",
    icon: "globe",
    prompt: "Search the web for the latest news about "
  }
];

/** The box after an idea is tapped: it replaces an empty box or another idea's words; typed words stay, the idea after them. */
export function withIdea(current: string, prompt: string): string {
  const typed = current.trim();
  if (!typed || CHAT_IDEAS.some((idea) => idea.prompt.trim() === typed)) return prompt;
  return `${current.trimEnd()}\n${prompt}`;
}
