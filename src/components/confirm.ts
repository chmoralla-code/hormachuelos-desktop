import { icon } from "./icons";

/**
 * A small in-app confirmation dialog for destructive actions. Callers await it:
 * it resolves `true` only after the user presses the confirm button, and `false`
 * for Cancel, Escape, or a click outside. Nothing is deleted before that second
 * answer, so a stray click on a trash icon can never destroy a chat on its own.
 */
export interface ConfirmOptions {
  /** Short question, e.g. "Delete this chat?". */
  title: string;
  /** One or two plain sentences saying what is about to happen. */
  message: string;
  /** Label of the destructive button, e.g. "Delete chat". */
  confirmLabel: string;
  /** "primary" for a choice that destroys nothing (Open it); red otherwise. */
  tone?: "danger" | "primary";
  /** Label of the button that answers no; "Cancel" when left out. */
  cancelLabel?: string;
}

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay ask-overlay";

    const modal = document.createElement("div");
    modal.className = "modal confirm-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", options.title);

    const title = document.createElement("div");
    title.className = "confirm-title";
    title.textContent = options.title;

    const message = document.createElement("p");
    message.className = "confirm-message";
    message.textContent = options.message;

    const actions = document.createElement("div");
    actions.className = "modal-actions";

    const cancel = document.createElement("button");
    cancel.className = "btn secondary";
    cancel.textContent = options.cancelLabel ?? "Cancel";

    const confirm = document.createElement("button");
    confirm.className = options.tone === "primary" ? "btn primary" : "btn danger";
    confirm.textContent = options.confirmLabel;

    actions.appendChild(cancel);
    actions.appendChild(confirm);
    modal.appendChild(title);
    modal.appendChild(message);
    modal.appendChild(actions);
    overlay.appendChild(modal);

    let answered = false;
    const finish = (answer: boolean) => {
      if (answered) return;
      answered = true;
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      resolve(answer);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    };

    cancel.addEventListener("click", () => finish(false));
    confirm.addEventListener("click", () => finish(true));
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) finish(false);
    });
    document.addEventListener("keydown", onKey, true);

    document.body.appendChild(overlay);
    // Cancel holds focus, so Enter alone can never confirm a deletion.
    cancel.focus();
  });
}

export interface AskTextOptions {
  title: string;
  message: string;
  value: string;
  confirmLabel: string;
  /** Why the text would be refused, or null when it is fine. Checked as the
   *  user types and again before confirming. */
  validate?: (value: string) => Promise<string | null>;
}

/**
 * A one-line text dialog, e.g. a new folder name. Resolves with the trimmed
 * text, or null for Cancel, Escape, or a click outside.
 */
export function askText(options: AskTextOptions): Promise<string | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay ask-overlay";
    const modal = document.createElement("div");
    modal.className = "modal confirm-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", options.title);

    const title = document.createElement("div");
    title.className = "confirm-title";
    title.textContent = options.title;
    const message = document.createElement("p");
    message.className = "confirm-message";
    message.textContent = options.message;
    const input = document.createElement("input");
    input.className = "text-input ask-text-input";
    input.value = options.value;
    const problem = document.createElement("div");
    problem.className = "browser-message error ask-text-problem";

    const actions = document.createElement("div");
    actions.className = "modal-actions";
    const cancel = document.createElement("button");
    cancel.className = "btn secondary";
    cancel.textContent = "Cancel";
    const confirm = document.createElement("button");
    confirm.className = "btn primary";
    confirm.textContent = options.confirmLabel;
    actions.append(cancel, confirm);
    modal.append(title, message, input, problem, actions);
    overlay.appendChild(modal);

    let answered = false;
    let seq = 0;
    const check = async (): Promise<boolean> => {
      const mine = ++seq;
      const reason = options.validate ? await options.validate(input.value) : null;
      if (mine !== seq) return !reason;
      problem.textContent = reason ?? "";
      input.classList.toggle("invalid", Boolean(reason));
      return !reason;
    };
    const finish = (value: string | null) => {
      if (answered) return;
      answered = true;
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      resolve(value);
    };
    const submit = async () => {
      const value = input.value.trim();
      if (!value || !(await check())) {
        input.focus();
        return;
      }
      finish(value);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(null);
      } else if (event.key === "Enter" && document.activeElement === input) {
        event.preventDefault();
        void submit();
      }
    };
    input.addEventListener("input", () => void check());
    cancel.addEventListener("click", () => finish(null));
    confirm.addEventListener("click", () => void submit());
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) finish(null);
    });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(overlay);
    input.focus();
    input.select();
  });
}

export interface EditNotesOptions {
  title: string;
  message: string;
  value: string;
  /** The most characters the notes may hold. */
  limit: number;
}

/**
 * A notes editor, e.g. what the agent remembers: several lines, a live count
 * against the limit, and Save accepts an empty box (it clears the notes).
 * Resolves with the text, or null for Cancel, Escape, or a click outside.
 */
export function editNotes(options: EditNotesOptions): Promise<string | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay ask-overlay";
    const modal = document.createElement("div");
    modal.className = "modal confirm-modal notes-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", options.title);

    const title = document.createElement("div");
    title.className = "confirm-title";
    title.textContent = options.title;
    const message = document.createElement("p");
    message.className = "confirm-message";
    message.textContent = options.message;
    const input = document.createElement("textarea");
    input.className = "text-input notes-input";
    input.value = options.value;
    input.spellcheck = true;
    input.placeholder = "- One note per line, e.g. Prices are in pesos";
    const count = document.createElement("div");
    count.className = "notes-count";

    const actions = document.createElement("div");
    actions.className = "modal-actions";
    const cancel = document.createElement("button");
    cancel.className = "btn secondary";
    cancel.textContent = "Cancel";
    const save = document.createElement("button");
    save.className = "btn primary";
    save.textContent = "Save";
    actions.append(cancel, save);
    modal.append(title, message, input, count, actions);
    overlay.appendChild(modal);

    const refresh = () => {
      const used = input.value.trim().length;
      const over = used > options.limit;
      count.textContent = `${used.toLocaleString()} / ${options.limit.toLocaleString()} characters${over ? " - too long" : ""}`;
      count.classList.toggle("over", over);
      input.classList.toggle("invalid", over);
      save.disabled = over;
    };
    const finish = (value: string | null) => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      resolve(value);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(null);
      } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !save.disabled) {
        event.preventDefault();
        finish(input.value.trim());
      }
    };
    input.addEventListener("input", refresh);
    cancel.addEventListener("click", () => finish(null));
    save.addEventListener("click", () => finish(input.value.trim()));
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) finish(null);
    });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(overlay);
    refresh();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  });
}

/** A row in `manageFiles`: a file's name and a short detail such as its size. */
export interface FileRow {
  name: string;
  detail: string;
}

export interface ManageFilesOptions {
  title: string;
  message: string;
  files: FileRow[];
  /** Pick files and add them: the list now and a line per file left out, or null when none was picked. */
  add: () => Promise<{ files: FileRow[]; refused: string[] } | null>;
  /** Remove one file: the list now. */
  remove: (name: string) => Promise<FileRow[]>;
}

/**
 * A list of files with Add files and a remove button on each row. Each change
 * happens as it is made; Done, Escape or a click outside only closes it.
 */
export function manageFiles(options: ManageFilesOptions): Promise<void> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay ask-overlay";
    const modal = document.createElement("div");
    modal.className = "modal confirm-modal files-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", options.title);

    const title = document.createElement("div");
    title.className = "confirm-title";
    title.textContent = options.title;
    const message = document.createElement("p");
    message.className = "confirm-message";
    message.textContent = options.message;
    const list = document.createElement("ul");
    list.className = "files-list";
    const note = document.createElement("p");
    note.className = "files-note";
    note.setAttribute("role", "status");

    const actions = document.createElement("div");
    actions.className = "modal-actions";
    const add = document.createElement("button");
    add.className = "btn secondary";
    add.textContent = "Add files";
    const done = document.createElement("button");
    done.className = "btn primary";
    done.textContent = "Done";
    actions.append(add, done);
    modal.append(title, message, list, note, actions);
    overlay.appendChild(modal);

    const say = (lines: string[]) => {
      note.textContent = lines.join("\n");
      note.hidden = lines.length === 0;
    };
    let busy = false;
    const work = async (job: () => Promise<void>) => {
      if (busy) return;
      busy = true;
      add.disabled = true;
      modal.classList.add("busy");
      try {
        await job();
      } catch (error) {
        say([String(error)]);
      } finally {
        busy = false;
        add.disabled = false;
        modal.classList.remove("busy");
      }
    };
    const render = (files: FileRow[]) => {
      list.replaceChildren();
      if (!files.length) {
        const empty = document.createElement("li");
        empty.className = "files-empty";
        empty.textContent = "No files yet.";
        list.appendChild(empty);
      }
      for (const file of files) {
        const row = document.createElement("li");
        row.className = "files-row";
        const name = document.createElement("span");
        name.className = "files-name";
        name.textContent = file.name;
        name.title = file.name;
        const detail = document.createElement("span");
        detail.className = "files-detail";
        detail.textContent = file.detail;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "thread-icon-btn files-remove";
        remove.setAttribute("aria-label", `Remove ${file.name}`);
        remove.title = "Remove";
        remove.appendChild(icon("x", 14));
        remove.addEventListener("click", () =>
          void work(async () => {
            say([]);
            render(await options.remove(file.name));
          })
        );
        row.append(icon("file", 15), name, detail, remove);
        list.appendChild(row);
      }
    };
    const finish = () => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      resolve();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish();
      }
    };
    add.addEventListener("click", () =>
      void work(async () => {
        const added = await options.add();
        if (!added) return;
        render(added.files);
        say(added.refused.length ? ["Not added:", ...added.refused] : []);
      })
    );
    done.addEventListener("click", finish);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) finish();
    });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(overlay);
    render(options.files);
    say([]);
    done.focus();
  });
}
