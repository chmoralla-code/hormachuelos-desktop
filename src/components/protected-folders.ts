import { api } from "../ipc";
import { icon } from "./icons";

/**
 * The Protected folders dialog: the folders of one project that automated
 * work must not change without the user's yes - live data, production
 * exports, sync folders. Offers folders that look like data as one-click
 * suggestions. Resolves with the new list, or null for Cancel.
 */
export function editProtectedFolders(options: {
  projectName: string;
  projectPath: string;
  current: string[];
  suggested: string[];
}): Promise<string[] | null> {
  return new Promise((resolve) => {
    const folders = options.current.slice();
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    const modal = document.createElement("div");
    modal.className = "modal confirm-modal protected-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "Protected folders");

    const title = document.createElement("div");
    title.className = "confirm-title";
    title.textContent = `Protected folders - ${options.projectName}`;
    const message = document.createElement("p");
    message.className = "confirm-message";
    message.textContent =
      "Live data the AI must not change on its own. Any step that would write, move or delete in these folders - or a command that names them - stops for your approval, even in Full access. Tests are told to use a temporary folder instead.";

    const list = document.createElement("div");
    list.className = "protected-list";
    const suggestions = document.createElement("div");
    suggestions.className = "protected-suggestions";

    const shown = (folder: string) => {
      const base = options.projectPath.replace(/[\\/]+$/, "");
      return folder.toLowerCase().startsWith(`${base.toLowerCase()}\\`) ||
        folder.toLowerCase().startsWith(`${base.toLowerCase()}/`)
        ? folder.slice(base.length + 1)
        : folder;
    };
    const has = (folder: string) =>
      folders.some((item) => shown(item).toLowerCase() === shown(folder).toLowerCase());

    const render = () => {
      list.replaceChildren();
      if (folders.length === 0) {
        const empty = document.createElement("div");
        empty.className = "protected-empty";
        empty.textContent = "No protected folders yet.";
        list.appendChild(empty);
      }
      folders.forEach((folder, index) => {
        const row = document.createElement("div");
        row.className = "protected-row";
        row.appendChild(icon("shield", 14));
        const name = document.createElement("span");
        name.className = "protected-name";
        name.textContent = shown(folder);
        name.title = folder;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "protected-remove";
        remove.title = "Stop protecting this folder";
        remove.appendChild(icon("x", 13));
        remove.addEventListener("click", () => {
          folders.splice(index, 1);
          render();
        });
        row.append(name, remove);
        list.appendChild(row);
      });
      suggestions.replaceChildren();
      const open = options.suggested.filter((folder) => !has(folder));
      if (open.length > 0) {
        const label = document.createElement("span");
        label.className = "protected-suggest-label";
        label.textContent = "Looks like data:";
        suggestions.appendChild(label);
        for (const folder of open) {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "protected-suggest";
          chip.textContent = `+ ${folder}`;
          chip.addEventListener("click", () => {
            folders.push(folder);
            render();
          });
          suggestions.appendChild(chip);
        }
      }
    };

    const add = document.createElement("button");
    add.type = "button";
    add.className = "btn secondary protected-add";
    add.textContent = "Add folder...";
    add.addEventListener("click", async () => {
      const picked = await api.pickFolder("Pick a folder to protect", options.projectPath);
      if (picked && !has(picked)) {
        folders.push(picked);
        render();
      }
    });

    const actions = document.createElement("div");
    actions.className = "modal-actions";
    const cancel = document.createElement("button");
    cancel.className = "btn secondary";
    cancel.textContent = "Cancel";
    const save = document.createElement("button");
    save.className = "btn primary";
    save.textContent = "Save";
    actions.append(cancel, save);
    modal.append(title, message, list, suggestions, add, actions);
    overlay.appendChild(modal);

    let answered = false;
    const finish = (value: string[] | null) => {
      if (answered) return;
      answered = true;
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      resolve(value);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(null);
      }
    };
    cancel.addEventListener("click", () => finish(null));
    save.addEventListener("click", () => finish(folders));
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) finish(null);
    });
    document.addEventListener("keydown", onKey, true);
    render();
    document.body.appendChild(overlay);
    save.focus();
  });
}
