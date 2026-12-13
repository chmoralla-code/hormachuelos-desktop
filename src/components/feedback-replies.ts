import "./feedback-convo.css";
import type { FeedbackReply } from "../cloud";

/**
 * The team's replies to the client's feedback (written in Telegram, see
 * 20261015180000_feedback_replies.sql) are read inside the Send feedback
 * window, under the client's own notes (feedback.ts). Until then, a dot on the
 * feedback button says one is waiting - never a pop-up over the work.
 *
 * The app asks on start, when the window comes back into focus (at most once
 * a minute), and every few minutes while it is open.
 */

export interface FeedbackReplyHooks {
  pull: () => Promise<FeedbackReply[]>;
}

const POLL_MS = 3 * 60_000;
const FOCUS_GAP_MS = 60_000;

let hooks: FeedbackReplyHooks | null = null;
const buttons: HTMLElement[] = [];
let unread = 0;
let lastAsk = 0;
let asking = false;

/** Show or take away the dot on every feedback button. */
function paint() {
  for (const button of buttons) {
    button.classList.add("has-fb-badge");
    let dot = button.querySelector<HTMLElement>(":scope > .fb-badge");
    if (unread > 0 && !dot) {
      dot = document.createElement("span");
      dot.className = "fb-badge";
      dot.setAttribute("aria-hidden", "true");
      button.appendChild(dot);
    } else if (unread === 0 && dot) {
      dot.remove();
    }
    const label = unread > 0 ? "Send feedback - the team replied to you" : "Send feedback";
    button.setAttribute("aria-label", label);
    button.title = label;
  }
}

/** A feedback button that wears the dot while a reply waits. */
export function registerFeedbackBadge(button: HTMLElement): void {
  if (!buttons.includes(button)) buttons.push(button);
  paint();
}

/** Ask for new replies now (the caller may force past the focus throttle). */
export async function checkFeedbackReplies(force = false): Promise<void> {
  if (!hooks || asking) return;
  if (!force && Date.now() - lastAsk < FOCUS_GAP_MS) return;
  asking = true;
  lastAsk = Date.now();
  try {
    unread = (await hooks.pull()).filter((reply) => !reply.read).length;
    paint();
  } catch {
    /* offline or signed out: the next check tries again */
  } finally {
    asking = false;
  }
}

/** The replies were just read in the feedback window. */
export function feedbackRepliesSeen(): void {
  unread = 0;
  paint();
}

/** Signed out: another account's replies must not leave a dot behind. */
export function clearFeedbackReplies(): void {
  unread = 0;
  paint();
}

/** Start checking for replies; call once at startup. */
export function installFeedbackReplies(next: FeedbackReplyHooks): void {
  hooks = next;
  void checkFeedbackReplies(true);
  window.addEventListener("focus", () => void checkFeedbackReplies());
  window.setInterval(() => void checkFeedbackReplies(true), POLL_MS);
}
