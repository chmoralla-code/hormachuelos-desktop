import { api, type AskAnswers, type AskOption, type AskQuestion, type AskReply } from "../ipc";
import { askCardOnScreen, dockAskCard } from "./ask-popup";
import type { DroppedItem } from "./drop-routing";
import { filesOnDisk, pathKind } from "./file-input";
import { icon } from "./icons";
import { showToast } from "./toast";
import "./ask-card.css";

export interface AskHandle {
  /** Resolves once every question has been answered or left to the agent. */
  answered: Promise<AskAnswers>;
  /** Close the card as if Escape was pressed; the run decides for itself. */
  cancel: () => void;
  /** Settle the round from outside the card - a phone answered it. */
  resolve: (answers: AskAnswers) => void;
}

export interface AskCardOptions {
  /** The composer the card docks above: the asking chat's own. */
  anchor?: HTMLElement | null;
  /** Who is asking, shown as a quiet line on top: the chat's title, and the
   *  subagent's task when one asks. */
  origin?: string;
  /** Where "Remember this choice" saves; absent hides the checkbox. */
  rememberScope?: "project" | "personal";
  /** Minutes before the card picks the recommended options itself; 0 or
   *  absent waits for as long as it takes. */
  waitMinutes?: number;
}

/** Keys 1-9 pick an option; a card has no more than nine worth numbering. */
const MAX_NUMBERED = 9;

let cardCount = 0;

/**
 * Questions from the app's own agent, drawn on one stepped card docked above
 * the chatbox: each question gets its own pass, a card with several questions
 * ends on a short review, and Escape leaves the rest open to the agent.
 *
 * Options are one click, or one key (1-9; Enter takes the focused or the
 * recommended one). A question may also be answered by typing, Back revisits
 * the previous question, and every question carries a Skip button so the run
 * is never blocked on a card the user would rather not answer. An option may
 * carry a preview - a palette, a picture, a snippet - for choices that are
 * easier seen than read.
 */
export function askQuestions(questions: AskQuestion[], options: AskCardOptions = {}): AskHandle {
  const dock = dockAskCard(options.anchor);
  const card = dock.card;
  const cardId = `ask-card-${++cardCount}`;
  card.setAttribute("aria-modal", "false");
  card.setAttribute("aria-labelledby", `${cardId}-title`);
  card.setAttribute("aria-describedby", `${cardId}-why`);

  // A typed answer can carry files, pictures, videos and folders, as the
  // chatbox does: they go back to the AI as their paths, which it opens with
  // its own tools. Each question keeps what was typed and attached, for Back.
  const drafts = new Map<number, { text: string; items: DroppedItem[] }>();
  let addFiles: ((files: File[]) => Promise<void>) | null = null;
  const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
  card.addEventListener("dragover", (event) => {
    if (!addFiles || !hasFiles(event)) return;
    // Kept here, so the chat behind does not take the drop for its own box.
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    card.classList.add("ask-dropping");
  });
  card.addEventListener("dragleave", (event) => {
    if (event.relatedTarget && card.contains(event.relatedTarget as Node)) return;
    card.classList.remove("ask-dropping");
  });
  card.addEventListener("drop", (event) => {
    card.classList.remove("ask-dropping");
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!addFiles || files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    void addFiles(files);
  });

  // Screen readers hear each new question as it appears, without the focus
  // having to land on its text first.
  const announcer = document.createElement("div");
  announcer.className = "ask-sr-only";
  announcer.setAttribute("role", "status");
  announcer.setAttribute("aria-live", "polite");

  const answers: AskReply[] = [];
  let index = 0;
  let reviewing = false;
  let settled = false;
  let resolve!: (value: AskAnswers) => void;
  const answered = new Promise<AskAnswers>((done) => {
    resolve = done;
  });

  // "If I don't answer": a countdown that picks the recommended options for
  // whatever is still open when it runs out. Off unless the user chose it.
  const waitMs = Math.max(0, (options.waitMinutes ?? 0) * 60_000);
  const deadline = waitMs > 0 ? Date.now() + waitMs : 0;
  let countdown: HTMLElement | null = null;
  let timer: number | undefined;

  const settle = (value: AskAnswers) => {
    if (settled) return;
    settled = true;
    if (timer !== undefined) window.clearInterval(timer);
    document.removeEventListener("keydown", onKey, true);
    dock.remove();
    resolve(value);
  };
  const finish = (cancelled: boolean) => settle({ answers, cancelled });

  const decideForUser = () => {
    // Everything was answered and only Send was left: those are the user's
    // own answers, not the card's guess.
    if (reviewing) {
      finish(false);
      return;
    }
    const decided = answers.slice(0, index);
    for (let at = decided.length; at < questions.length; at++) {
      const pick = recommendedOf(questions[at]);
      decided.push(pick ? { values: [pick.label], skipped: false } : { values: [], skipped: true });
    }
    settle({ answers: decided, cancelled: false, timedOut: true });
  };

  const tick = () => {
    if (!deadline || !countdown) return;
    const left = deadline - Date.now();
    if (left <= 0) {
      decideForUser();
      return;
    }
    const minutes = Math.floor(left / 60_000);
    const seconds = Math.floor((left % 60_000) / 1000);
    countdown.textContent = `No answer in ${minutes}:${String(seconds).padStart(2, "0")} → the recommended choice is used`;
  };

  const onKey = (event: KeyboardEvent) => {
    // A card waiting inside a chat that is not on screen must not be settled
    // by keys pressed in the chat the user is actually looking at.
    if (!askCardOnScreen(card)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      finish(true);
      return;
    }
    // Shortcuts only while the card has the focus (or nothing does): a "1"
    // typed into the chat box, or any field, is text - never a choice.
    const active = document.activeElement;
    const focusFree = !active || active === document.body;
    const inCard = !!active && card.contains(active);
    const typing = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || (active as HTMLElement | null)?.isContentEditable;
    if (!(focusFree || inCard) || typing || reviewing || event.ctrlKey || event.metaKey || event.altKey) return;
    const choices = [...card.querySelectorAll<HTMLButtonElement>(".ask-option")];
    if (choices.length === 0) return;
    // 1-9 press that option, as a click would.
    if (/^[1-9]$/.test(event.key)) {
      const choice = choices[Number(event.key) - 1];
      if (choice) {
        event.preventDefault();
        choice.click();
      }
      return;
    }
    // Arrows walk the options.
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const at = choices.indexOf(active as HTMLButtonElement);
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = choices[(at + step + choices.length) % choices.length];
      event.preventDefault();
      next?.focus();
      return;
    }
    // Enter with no button focused takes the recommended one; a focused
    // button (an option, Skip, Back) is pressed by the browser as usual.
    if (event.key === "Enter" && !(active instanceof HTMLButtonElement)) {
      const question = questions[index];
      const pick = question && !question.multiSelect ? recommendedOf(question) : null;
      if (pick) {
        event.preventDefault();
        advance({ values: [pick.label], skipped: false });
      }
    }
  };

  const advance = (reply: AskReply) => {
    answers[index] = reply;
    answers.length = index + 1;
    index += 1;
    if (index >= questions.length) {
      // One question needs no review; several get a last look before sending.
      if (questions.length > 1) {
        reviewing = true;
        renderReview();
      } else {
        finish(false);
      }
      return;
    }
    render();
  };

  const back = () => {
    if (reviewing) {
      reviewing = false;
      index = questions.length - 1;
    } else if (index > 0) {
      index -= 1;
    }
    render();
  };

  /** The shared top of every pass: who asks, the step, and the countdown. */
  const renderTop = (step: string | null) => {
    card.textContent = "";
    card.appendChild(announcer);
    if (options.origin?.trim()) {
      const origin = document.createElement("div");
      origin.className = "ask-origin";
      origin.textContent = options.origin.trim();
      card.appendChild(origin);
    }
    if (step) {
      const line = document.createElement("div");
      line.className = "ask-step";
      line.textContent = step;
      card.appendChild(line);
    }
    if (deadline) {
      countdown = document.createElement("div");
      countdown.className = "ask-countdown";
      card.appendChild(countdown);
      tick();
    }
  };

  const render = () => {
    const question = questions[index];
    if (!question) {
      // No questions to show (or the list ran out): nothing to wait for.
      finish(true);
      return;
    }
    renderTop(questions.length > 1 ? `Question ${index + 1} of ${questions.length}` : null);
    if (question.header?.trim()) {
      const header = document.createElement("div");
      header.className = "ask-header";
      header.textContent = question.header.trim();
      card.appendChild(header);
    }
    const title = document.createElement("div");
    title.className = "ask-title";
    title.id = `${cardId}-title`;
    title.textContent = question.question.trim() || "A question from the running task";
    card.appendChild(title);
    const why = document.createElement("p");
    why.className = "ask-message";
    why.id = `${cardId}-why`;
    why.textContent = question.why?.trim() ?? "";
    why.hidden = !why.textContent;
    card.appendChild(why);
    announcer.textContent = `${questions.length > 1 ? `Question ${index + 1} of ${questions.length}. ` : ""}${title.textContent}`;

    const choices = question.options ?? [];
    const earlier = answers[index];
    const input = document.createElement("input");
    input.className = "ask-input";
    input.type = "text";
    input.placeholder = choices.length > 0 ? "Or type your own answer" : "Type your answer";
    input.setAttribute("aria-label", input.placeholder);
    const items: DroppedItem[] = [];
    // Back to a question answered by typing: the words and files are still there.
    if (earlier && !earlier.skipped && earlier.values.length === 1 && !choices.some((option) => option.label === earlier.values[0])) {
      const draft = drafts.get(index);
      input.value = draft?.text ?? earlier.values[0];
      items.push(...(draft?.items ?? []));
    }

    // The typed answer's box: attached files above, the paperclip, the words,
    // and (beside options) a send arrow.
    const compose = document.createElement("div");
    compose.className = "ask-compose";
    const tray = document.createElement("div");
    tray.className = "ask-attachments";
    const line = document.createElement("div");
    line.className = "ask-compose-row";
    const iconButton = (name: string, label: string, run: () => void) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ask-icon-btn";
      button.title = label;
      button.setAttribute("aria-label", label);
      button.appendChild(icon(name, 16));
      button.addEventListener("click", run);
      return button;
    };
    let syncCompose = () => {};
    const renderTray = () => {
      tray.textContent = "";
      items.forEach((item, at) => {
        const kind = pathKind(item);
        const chip = document.createElement("span");
        chip.className = "ask-file";
        chip.title = item.path;
        const mark = document.createElement("span");
        mark.className = "ask-file-mark";
        mark.appendChild(icon(kind === "folder" ? "folder" : kind === "image" ? "image" : kind === "video" ? "film" : "file", 14));
        if (kind === "image") {
          void api
            .imagePreview(item.path)
            .then((url) => {
              const thumb = document.createElement("img");
              thumb.src = url;
              thumb.alt = "";
              mark.replaceChildren(thumb);
            })
            .catch(() => {});
        }
        const name = document.createElement("span");
        name.className = "ask-file-name";
        name.textContent = item.path.split(/[\/]/).filter(Boolean).pop() ?? item.path;
        const remove = iconButton("x", `Remove ${name.textContent}`, () => {
          items.splice(at, 1);
          renderTray();
          input.focus();
        });
        remove.classList.add("ask-file-remove");
        chip.append(mark, name, remove);
        tray.appendChild(chip);
      });
      syncCompose();
    };
    const addItems = (found: DroppedItem[]) => {
      for (const item of found) if (!items.some((had) => had.path === item.path)) items.push(item);
      renderTray();
      input.focus();
    };
    addFiles = async (files) => addItems(await filesOnDisk(files));
    const attach = iconButton("paperclip", "Attach files", () => {
      api
        .pickFiles()
        .then((picked) => addItems(picked.map((info) => ({ path: info.path, folder: false }))))
        .catch((error: unknown) => showToast(`Could not attach files: ${error}`, true));
    });
    input.addEventListener("paste", (event) => {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length === 0) return;
      event.preventDefault();
      // Copied in Explorer: the real paths, folders included; else the bytes.
      void api
        .clipboardPaths()
        .catch(() => [])
        .then(async (copied) => addItems(copied.length > 0 ? copied : await filesOnDisk(files)));
    });
    line.append(attach, input);
    compose.append(tray, line);
    /** The typed words, with the attached paths listed under them. */
    const typedAnswer = () => {
      const text = input.value.trim();
      if (items.length === 0) return text;
      const listed = items.map((item) => `- ${item.path} (${pathKind(item)})`);
      return [text, "Attached by the user:", ...listed].filter(Boolean).join("\n");
    };
    const keepDraft = () => drafts.set(index, { text: input.value.trim(), items: [...items] });

    const remember = rememberBox(options.rememberScope, earlier?.remember ?? false);
    const reply = (values: string[]): AskReply => ({
      values,
      skipped: false,
      remember: remember?.checked ?? false
    });

    const sendTyped = () => {
      const text = typedAnswer();
      if (!text) return;
      keepDraft();
      advance(reply([text]));
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        if (question.multiSelect) confirmMulti();
        else sendTyped();
      }
    });

    // Multi-select: Done stays off until something is picked or typed, and
    // says why, instead of a button that silently does nothing.
    const selected = new Set<string>(question.multiSelect && earlier && !earlier.skipped ? earlier.values : []);
    const hint = document.createElement("div");
    hint.className = "ask-hint";
    let nextButton: HTMLButtonElement | null = null;
    const syncMulti = () => {
      if (!nextButton) return;
      const ready = selected.size > 0 || typedAnswer().length > 0;
      nextButton.disabled = !ready;
      hint.textContent = ready ? "" : "Pick one or more, type an answer, or Skip.";
    };
    const confirmMulti = () => {
      const values = choices.map((option) => option.label).filter((label) => selected.has(label));
      const typed = typedAnswer();
      if (typed) values.push(typed);
      if (values.length === 0) {
        syncMulti();
        return;
      }
      keepDraft();
      advance(reply(values));
    };

    if (choices.length > 0) {
      const visual = choices.some((option) => option.preview);
      const list = document.createElement("div");
      list.className = visual ? "ask-options ask-options-visual" : "ask-options";
      list.setAttribute("role", question.multiSelect ? "group" : "radiogroup");
      list.setAttribute("aria-labelledby", title.id);
      choices.forEach((option, at) => {
        const choice = document.createElement("button");
        choice.type = "button";
        choice.className = "ask-option";
        choice.setAttribute("role", question.multiSelect ? "checkbox" : "radio");
        const picked = question.multiSelect ? selected.has(option.label) : earlier?.values[0] === option.label;
        choice.setAttribute("aria-checked", picked ? "true" : "false");
        choice.classList.toggle("selected", picked);
        if (option.preview) choice.appendChild(previewOf(option));
        const head = document.createElement("span");
        head.className = "ask-option-head";
        if (at < MAX_NUMBERED) {
          const key = document.createElement("kbd");
          key.className = "ask-key";
          key.textContent = String(at + 1);
          key.setAttribute("aria-hidden", "true");
          head.appendChild(key);
        }
        const label = document.createElement("span");
        label.className = "ask-option-label";
        label.textContent = option.label;
        head.appendChild(label);
        // In a list the tag rides beside the label; on a visual card it sits at
        // the card's foot, so a long title never pushes it onto a line of its own.
        let tag: HTMLElement | null = null;
        if (option.recommended) {
          tag = document.createElement("span");
          tag.className = "ask-tag";
          tag.textContent = "Recommended";
          if (!visual) head.appendChild(tag);
        }
        choice.classList.toggle("is-recommended", Boolean(option.recommended));
        choice.appendChild(head);
        if (option.description?.trim()) {
          const description = document.createElement("span");
          description.className = "ask-option-desc";
          description.textContent = option.description.trim();
          choice.appendChild(description);
        }
        if (tag && visual) choice.appendChild(tag);
        if (question.multiSelect) {
          choice.addEventListener("click", () => {
            if (selected.has(option.label)) selected.delete(option.label);
            else selected.add(option.label);
            const on = selected.has(option.label);
            choice.classList.toggle("selected", on);
            choice.setAttribute("aria-checked", on ? "true" : "false");
            syncMulti();
          });
        } else {
          choice.addEventListener("click", () => advance(reply([option.label])));
        }
        list.appendChild(choice);
      });
      card.appendChild(list);
    }
    // Beside options, a send arrow; a card with no options sends from its footer.
    if (choices.length > 0) {
      const send = iconButton("arrowUp", "Send this answer", () => (question.multiSelect ? confirmMulti() : sendTyped()));
      send.classList.add("ask-send");
      line.appendChild(send);
      syncCompose = () => {
        send.disabled = typedAnswer().length === 0;
        syncMulti();
      };
      input.addEventListener("input", () => syncCompose());
    } else {
      syncCompose = () => syncMulti();
    }
    renderTray();
    card.appendChild(compose);
    card.appendChild(hint);

    // One footer row: "Remember this choice" on the left, the buttons on the right.
    const actions = document.createElement("div");
    actions.className = "ask-actions";
    if (remember) actions.appendChild(remember.parentElement!);
    if (index > 0) {
      const backButton = document.createElement("button");
      backButton.type = "button";
      backButton.className = "btn secondary ask-back";
      backButton.textContent = "Back";
      backButton.addEventListener("click", back);
      actions.appendChild(backButton);
    }
    const skip = document.createElement("button");
    skip.type = "button";
    skip.className = "btn secondary";
    skip.textContent = "Skip";
    skip.title = "Let the AI decide this one and say what it assumed";
    skip.addEventListener("click", () => advance({ values: [], skipped: true }));
    actions.appendChild(skip);
    const last = index + 1 >= questions.length;
    if (choices.length === 0) {
      const send = document.createElement("button");
      send.type = "button";
      send.className = "btn primary";
      send.textContent = last && questions.length === 1 ? "Done" : "Next";
      send.addEventListener("click", sendTyped);
      actions.appendChild(send);
    } else if (question.multiSelect) {
      nextButton = document.createElement("button");
      nextButton.type = "button";
      nextButton.className = "btn primary";
      nextButton.textContent = last && questions.length === 1 ? "Done" : "Next";
      nextButton.addEventListener("click", confirmMulti);
      input.addEventListener("input", syncMulti);
      syncCompose();
      actions.appendChild(nextButton);
      syncMulti();
    }
    card.appendChild(actions);
    (card.querySelector<HTMLElement>(".ask-option") ?? input).focus();
  };

  /** Several questions end on a last look: every answer, Back, and Send. */
  const renderReview = () => {
    addFiles = null;
    renderTop("Your answers");
    const title = document.createElement("div");
    title.className = "ask-title";
    title.id = `${cardId}-title`;
    title.textContent = "Send these answers?";
    card.appendChild(title);
    announcer.textContent = "Review your answers, then send.";
    const list = document.createElement("dl");
    list.className = "ask-review";
    questions.forEach((question, at) => {
      const reply = answers[at];
      const term = document.createElement("dt");
      term.textContent = question.question.trim();
      const value = document.createElement("dd");
      value.textContent =
        reply && !reply.skipped && reply.values.length > 0 ? reply.values.join(", ") : "Left to the AI";
      if (reply?.remember) value.textContent += " · remembered";
      list.append(term, value);
    });
    card.appendChild(list);
    const actions = document.createElement("div");
    actions.className = "ask-actions";
    const backButton = document.createElement("button");
    backButton.type = "button";
    backButton.className = "btn secondary";
    backButton.textContent = "Back";
    backButton.addEventListener("click", back);
    const send = document.createElement("button");
    send.type = "button";
    send.className = "btn primary";
    send.textContent = "Send";
    send.addEventListener("click", () => finish(false));
    actions.append(backButton, send);
    card.appendChild(actions);
    send.focus();
  };

  document.addEventListener("keydown", onKey, true);
  render();
  if (deadline) timer = window.setInterval(tick, 1000);
  return { answered, cancel: () => finish(true), resolve: settle };
}

/** The option the agent marked as its own choice, if any. */
function recommendedOf(question: AskQuestion): AskOption | null {
  return (question.options ?? []).find((option) => option.recommended) ?? null;
}

/** The "Remember this choice" checkbox; null when the caller hides it. */
function rememberBox(scope: AskCardOptions["rememberScope"], checked: boolean): HTMLInputElement | null {
  if (!scope) return null;
  const label = document.createElement("label");
  label.className = "ask-remember";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = checked;
  label.appendChild(box);
  label.appendChild(
    document.createTextNode(
      scope === "project" ? "Remember this choice for this project" : "Remember this choice for future chats"
    )
  );
  label.title = "Saved to memory, so the AI reads it next time instead of asking again. Edit it from the project menu.";
  return box;
}

/** What an option shows beside its label: a palette, a picture or a snippet. */
function previewOf(option: AskOption): HTMLElement {
  const box = document.createElement("span");
  box.className = "ask-preview";
  box.setAttribute("aria-hidden", "true");
  const preview = option.preview!;
  if (preview.kind === "colors") {
    box.classList.add("ask-preview-colors");
    for (const color of preview.colors) {
      const swatch = document.createElement("span");
      swatch.className = "ask-swatch";
      swatch.style.background = color;
      swatch.title = color;
      box.appendChild(swatch);
    }
  } else if (preview.kind === "image") {
    box.classList.add("ask-preview-image");
    const image = document.createElement("img");
    image.src = preview.src;
    image.alt = "";
    image.decoding = "async";
    box.appendChild(image);
  } else {
    box.classList.add("ask-preview-code");
    // The box clips a long preview; the whole text is on hover.
    box.title = preview.text;
    const code = document.createElement("code");
    code.textContent = preview.text;
    box.appendChild(code);
  }
  return box;
}
