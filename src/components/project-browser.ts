import { api, type DirListing } from "../ipc";
import { icon } from "./icons";

export type BrowserMode = "open" | "create";

interface Crumb {
  label: string;
  path: string;
}

/**
 * Full-folder navigation for opening or creating a project: drives, a
 * clickable breadcrumb, subfolder drill-down, and inline folder creation.
 * The Windows folder picker is one click away for anyone who prefers it, and
 * a new project starts in the Projects folder (Documents\Hormachuelos).
 *
 * Laid out like a file dialog: a header, one path bar (up, breadcrumb, new
 * folder, type a path, Browse), a Locations rail beside the folder list, and
 * a footer naming the folder the main button acts on.
 */
export class ProjectBrowser {
  node: HTMLElement;
  private titleEl: HTMLElement;
  private subtitleEl: HTMLElement;
  private crumbsEl: HTMLElement;
  private drivesEl: HTMLElement;
  private listEl: HTMLElement;
  private nameRow: HTMLElement;
  private nameInput: HTMLInputElement;
  private messageEl: HTMLElement;
  private upBtn: HTMLButtonElement;
  private primaryBtn: HTMLButtonElement;
  private whereEl: HTMLElement;
  private addressInput: HTMLInputElement;
  private addressForm: HTMLFormElement;
  private newRow: HTMLElement;
  private newInput: HTMLInputElement;
  private currentEl: HTMLElement;
  private projectsHome: string | null = null;
  private listing: DirListing | null = null;
  private checkTimer: number | undefined;
  private checkSeq = 0;
  private mode: BrowserMode = "open";
  private onOpen: (path: string) => void;
  private onCreate: (parent: string, name: string) => void;

  constructor(onOpen: (path: string) => void, onCreate: (parent: string, name: string) => void) {
    this.onOpen = onOpen;
    this.onCreate = onCreate;
    this.node = document.createElement("div");
    this.node.className = "modal-overlay hidden";
    const modal = document.createElement("div");
    modal.className = "modal browser-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");

    // Header: a folder badge, the title and one line on what to do.
    const header = document.createElement("div");
    header.className = "browser-head";
    const badge = document.createElement("span");
    badge.className = "browser-head-badge";
    badge.appendChild(icon("folderOpen", 18));
    const heading = document.createElement("div");
    heading.className = "browser-head-text";
    this.titleEl = document.createElement("h2");
    this.subtitleEl = document.createElement("p");
    heading.append(this.titleEl, this.subtitleEl);
    const closeBtn = document.createElement("button");
    closeBtn.className = "icon-btn";
    closeBtn.title = "Close";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.appendChild(icon("x", 16));
    closeBtn.addEventListener("click", () => this.close());
    header.append(badge, heading, closeBtn);
    modal.setAttribute("aria-labelledby", "browser-title");
    this.titleEl.id = "browser-title";

    // The path bar: up, where you are (or a typed path), and the tools.
    const bar = document.createElement("div");
    bar.className = "browser-bar";
    this.upBtn = this.barButton("up", "Parent folder", () => this.goUp());
    this.crumbsEl = document.createElement("div");
    this.crumbsEl.className = "browser-crumbs";

    // The address box: the folder on screen, as text. Paste any path here
    // (quotes and all) and press Enter - Open opens it, New project goes
    // into it as the place the project is made. Escape goes back.
    this.addressForm = document.createElement("form");
    this.addressForm.className = "browser-address";
    this.addressForm.hidden = true;
    this.addressInput = document.createElement("input");
    this.addressInput.className = "browser-address-input";
    this.addressInput.spellcheck = false;
    this.addressInput.placeholder = "Paste a folder path, e.g. C:\\Users\\Me\\Projects\\my-app";
    this.addressInput.setAttribute("aria-label", "Folder path");
    this.addressForm.appendChild(this.addressInput);
    this.addressForm.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.goToAddress();
    });
    this.addressInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.showAddress(false);
      }
    });
    // A folder copied in File Explorer (Ctrl+C) puts no text on the clipboard,
    // only its place on disk: the paste then goes to that folder.
    this.addressInput.addEventListener("paste", (event) => {
      if (event.clipboardData?.getData("text/plain").trim()) return;
      event.preventDefault();
      void this.goToCopiedFolder();
    });
    // Ctrl+V anywhere else in the window does the same, for a copied folder or
    // a copied path; a text box keeps its own paste.
    document.addEventListener("paste", (event) => {
      if (this.node.classList.contains("hidden")) return;
      if ((event.target as HTMLElement | null)?.closest?.("input, textarea")) return;
      event.preventDefault();
      const text = event.clipboardData?.getData("text/plain").trim() ?? "";
      if (text) void this.goToFolder(text);
      else void this.goToCopiedFolder();
    });
    this.addressInput.addEventListener("blur", () => {
      if (!this.addressInput.value.trim() || this.addressInput.value === this.listing?.path) this.showAddress(false);
    });
    // A click on the bar's empty space turns it into the address box.
    this.crumbsEl.addEventListener("click", (event) => {
      if (event.target === this.crumbsEl) this.showAddress(true);
    });

    const newFolderBtn = this.barButton("folderPlus", "New folder", () => this.showNewFolder(true));
    const typeBtn = this.barButton("edit", "Type or paste a path", () => this.showAddress(this.addressForm.hidden));
    const pickBtn = document.createElement("button");
    pickBtn.type = "button";
    pickBtn.className = "btn secondary browser-pick";
    pickBtn.textContent = "Browse…";
    pickBtn.title = "Choose the folder with the Windows folder picker";
    pickBtn.addEventListener("click", () => void this.pickWithWindows());
    const tools = document.createElement("div");
    tools.className = "browser-bar-tools";
    tools.append(newFolderBtn, typeBtn, pickBtn);
    bar.append(this.upBtn, this.crumbsEl, this.addressForm, tools);

    // Body: Locations on the left, the folder list on the right.
    const body = document.createElement("div");
    body.className = "browser-body";
    const rail = document.createElement("nav");
    rail.className = "browser-rail";
    rail.setAttribute("aria-label", "Locations");
    const railLabel = document.createElement("div");
    railLabel.className = "browser-rail-label";
    railLabel.textContent = "Locations";
    this.drivesEl = document.createElement("div");
    this.drivesEl.className = "browser-drives";
    rail.append(railLabel, this.drivesEl);

    const pane = document.createElement("div");
    pane.className = "browser-pane";
    // A new folder is named in a row at the top of the list.
    this.newRow = document.createElement("form");
    this.newRow.className = "browser-new-row";
    this.newRow.hidden = true;
    this.newRow.appendChild(icon("folderPlus", 15));
    this.newInput = document.createElement("input");
    this.newInput.className = "browser-new-input";
    this.newInput.placeholder = "New folder name";
    this.newInput.setAttribute("aria-label", "New folder name");
    const newBtn = document.createElement("button");
    newBtn.type = "submit";
    newBtn.className = "btn primary browser-new-create";
    newBtn.textContent = "Create";
    const newCancel = document.createElement("button");
    newCancel.type = "button";
    newCancel.className = "icon-btn";
    newCancel.title = "Cancel";
    newCancel.setAttribute("aria-label", "Cancel");
    newCancel.appendChild(icon("x", 14));
    newCancel.addEventListener("click", () => this.showNewFolder(false));
    this.newRow.append(this.newInput, newBtn, newCancel);
    this.newRow.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.createFolder(this.newInput);
    });
    this.newInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.showNewFolder(false);
      }
    });
    this.listEl = document.createElement("div");
    this.listEl.className = "browser-list";
    this.listEl.setAttribute("role", "list");
    pane.append(this.newRow, this.listEl);
    body.append(rail, pane);

    this.nameRow = document.createElement("div");
    this.nameRow.className = "field-row browser-name";
    const nameLabel = document.createElement("label");
    nameLabel.textContent = "New project name";
    this.nameInput = document.createElement("input");
    this.nameInput.className = "text-input";
    this.nameInput.placeholder = "my-project";
    this.nameInput.addEventListener("input", () => this.scheduleNameCheck());
    this.nameInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void this.primary();
      }
    });
    this.whereEl = document.createElement("div");
    this.whereEl.className = "field-hint browser-where";
    this.nameRow.appendChild(nameLabel);
    this.nameRow.appendChild(this.nameInput);
    this.nameRow.appendChild(this.whereEl);

    this.messageEl = document.createElement("div");
    this.messageEl.className = "browser-message";
    this.messageEl.setAttribute("aria-live", "polite");

    // Footer: the folder the main button acts on, then Cancel and the action.
    const footer = document.createElement("div");
    footer.className = "browser-foot";
    this.currentEl = document.createElement("div");
    this.currentEl.className = "browser-current";
    const cancelBtn = document.createElement("button");
    cancelBtn.className = "btn secondary";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => this.close());
    this.primaryBtn = document.createElement("button");
    this.primaryBtn.className = "btn primary";
    this.primaryBtn.addEventListener("click", () => void this.primary());
    footer.append(this.currentEl, cancelBtn, this.primaryBtn);

    modal.append(header, bar, body, this.nameRow, this.messageEl, footer);
    this.node.appendChild(modal);
    this.node.addEventListener("click", (event) => {
      if (event.target === this.node) this.close();
    });
    this.node.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !this.node.classList.contains("hidden")) this.close();
    });
  }

  private barButton(name: string, title: string, run: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "icon-btn browser-bar-btn";
    button.title = title;
    button.setAttribute("aria-label", title);
    button.appendChild(icon(name, 16));
    button.addEventListener("click", run);
    return button;
  }

  /** Swap the breadcrumb for the address box (and back). */
  private showAddress(on: boolean) {
    this.addressForm.hidden = !on;
    this.crumbsEl.hidden = on;
    if (on) {
      this.addressInput.value = this.listing?.path ?? "";
      this.addressInput.focus();
      this.addressInput.select();
    }
  }

  private showNewFolder(on: boolean) {
    this.newRow.hidden = !on;
    this.newInput.value = "";
    if (on) this.newInput.focus();
  }

  async open(mode: BrowserMode, startPath?: string | null) {
    this.mode = mode;
    this.titleEl.textContent = mode === "create" ? "New project" : "Open project";
    this.subtitleEl.textContent =
      mode === "create"
        ? "Choose where the project goes, then name it."
        : "Choose the folder your project lives in.";
    this.primaryBtn.textContent = mode === "create" ? "Create project" : "Open this folder";
    this.nameRow.hidden = mode !== "create";
    this.nameInput.value = "";
    this.nameInput.classList.remove("invalid");
    this.whereEl.hidden = false;
    this.showAddress(false);
    this.showNewFolder(false);
    this.setMessage("");
    this.node.classList.remove("hidden");
    if (this.projectsHome === null) {
      try {
        this.projectsHome = await api.projectsHome();
      } catch {
        this.projectsHome = "";
      }
    }
    // A new project starts in the Projects folder, not inside whatever
    // project happens to be open; opening one starts where the user was.
    let start = startPath ?? null;
    if (mode === "create" && this.projectsHome) start = this.projectsHome;
    await this.navigate(start);
    if (mode === "create") this.nameInput.focus();
  }

  close() {
    this.node.classList.add("hidden");
  }

  private setMessage(text: string, error = false) {
    this.messageEl.textContent = text;
    this.messageEl.classList.toggle("error", error);
  }

  private async navigate(path: string | null) {
    this.setMessage("Loading...");
    try {
      const listing = await api.browseDirs(path);
      this.listing = listing;
      this.render();
      this.addressInput.value = listing.path;
      this.showAddress(false);
      this.setMessage("");
      this.updateWhere();
      if (this.mode === "create" && this.nameInput.value.trim()) this.scheduleNameCheck();
    } catch (error) {
      this.setMessage(String(error), true);
    }
  }

  private goUp() {
    const parent = this.listing?.parent;
    if (parent) void this.navigate(parent);
    else void this.navigate(null);
  }

  private crumbs(path: string): Crumb[] {
    const parts = path.split(/[\\/]+/).filter(Boolean);
    const out: Crumb[] = [];
    let accumulated = "";
    for (const part of parts) {
      accumulated = accumulated ? `${accumulated}\\${part}` : part;
      const isDrive = /^[A-Za-z]:$/.test(part);
      out.push({ label: part, path: isDrive ? `${part}\\` : accumulated });
    }
    return out;
  }

  private render() {
    const listing = this.listing;
    if (!listing) return;

    this.upBtn.disabled = !listing.parent;
    this.upBtn.classList.toggle("disabled", !listing.parent);

    // Breadcrumb: This PC > S: > uncensored; the last one is where you are.
    this.crumbsEl.innerHTML = "";
    const trail: Crumb[] = [{ label: "This PC", path: "" }, ...this.crumbs(listing.path)];
    trail.forEach((crumb, index) => {
      if (index > 0) {
        const separator = document.createElement("span");
        separator.className = "crumb-sep";
        separator.setAttribute("aria-hidden", "true");
        separator.appendChild(icon("chevron", 12));
        this.crumbsEl.appendChild(separator);
      }
      const button = document.createElement("button");
      button.type = "button";
      button.className = "crumb";
      button.textContent = crumb.label;
      if (index === trail.length - 1) button.setAttribute("aria-current", "location");
      button.addEventListener("click", () => void this.navigate(crumb.path || null));
      this.crumbsEl.appendChild(button);
    });
    // Keep the end of a long path in view.
    this.crumbsEl.scrollLeft = this.crumbsEl.scrollWidth;

    // Locations: the Projects folder, then each drive.
    this.drivesEl.innerHTML = "";
    // The place you are in: the Projects folder (or a folder inside it), else
    // the drive the folder is on.
    const norm = (path: string) => path.replace(/[\\/]+$/, "").toLowerCase();
    const here = norm(listing.path);
    const home = this.projectsHome ? norm(this.projectsHome) : "";
    const inHome = home !== "" && (here === home || here.startsWith(`${home}\\`));
    const place = (label: string, path: string, name: string, drive: boolean) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "browser-place";
      button.title = path;
      const active = drive ? here !== "" && !inHome && here.startsWith(norm(path)) : inHome;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "location");
      button.appendChild(icon(name, 15));
      const text = document.createElement("span");
      text.textContent = label;
      button.appendChild(text);
      button.addEventListener("click", () => void this.navigate(path));
      this.drivesEl.appendChild(button);
    };
    if (this.projectsHome) place("Projects", this.projectsHome, "folder", false);
    for (const drive of listing.drives) {
      place(`Local Disk (${drive.replace(/[\\/]+$/, "")})`, drive, "save", true);
    }

    this.listEl.innerHTML = "";
    if (listing.entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "browser-empty";
      empty.appendChild(icon("folder", 22));
      const words = document.createElement("span");
      words.textContent = "No folders inside";
      empty.appendChild(words);
      this.listEl.appendChild(empty);
    } else {
      for (const entry of listing.entries) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "browser-row";
        row.setAttribute("role", "listitem");
        // Hidden tool folders (.git, .vercel) stay listed but step back.
        if (entry.name.startsWith(".")) row.classList.add("quiet");
        row.title = entry.path;
        row.appendChild(icon("folder", 15));
        const label = document.createElement("span");
        label.className = "browser-row-name";
        label.textContent = entry.name;
        row.appendChild(label);
        const go = document.createElement("span");
        go.className = "browser-row-go";
        go.appendChild(icon("chevron", 13));
        row.appendChild(go);
        row.addEventListener("click", () => void this.navigate(entry.path));
        row.addEventListener("dblclick", () => {
          this.nameInput.value = this.nameInput.value || entry.name;
        });
        this.listEl.appendChild(row);
      }
    }

    // The footer names the folder the main button acts on.
    this.currentEl.innerHTML = "";
    this.currentEl.appendChild(icon("folderOpen", 14));
    const where = document.createElement("span");
    where.textContent = listing.path || "This PC";
    this.currentEl.title = listing.path;
    this.currentEl.appendChild(where);
    this.primaryBtn.disabled = !listing.path;
  }

  private async createFolder(input: HTMLInputElement) {
    const name = input.value.trim();
    if (!name || !this.listing) return;
    try {
      const created = await api.createFolder(this.listing.path, name);
      this.showNewFolder(false);
      await this.navigate(created);
    } catch (error) {
      this.setMessage(String(error), true);
    }
  }

  /** Where the new project will be made, under the name field. */
  private updateWhere() {
    if (this.mode !== "create" || !this.listing) return;
    const name = this.nameInput.value.trim();
    const base = this.listing.path.replace(/[\\/]+$/, "");
    this.whereEl.textContent = name
      ? `It will be made at ${base}\\${name}`
      : `It will be made inside ${base}`;
  }

  /** Check the name as the user types: characters Windows refuses, names it
   *  keeps for itself, and a folder already there. */
  private scheduleNameCheck() {
    this.updateWhere();
    window.clearTimeout(this.checkTimer);
    this.checkTimer = window.setTimeout(() => void this.checkName(), 180);
  }

  private async checkName(): Promise<string | null> {
    const name = this.nameInput.value;
    const seq = ++this.checkSeq;
    if (!name.trim()) {
      this.setMessage("");
      this.nameInput.classList.remove("invalid");
      this.whereEl.hidden = false;
      return null;
    }
    let problem: string | null = null;
    try {
      problem = await api.checkProjectName(this.listing?.path ?? null, name);
    } catch {
      problem = null;
    }
    if (seq !== this.checkSeq) return problem;
    this.setMessage(problem ?? "", Boolean(problem));
    this.nameInput.classList.toggle("invalid", Boolean(problem));
    this.whereEl.hidden = Boolean(problem);
    return problem;
  }

  /** The folder copied in File Explorer (a copied file: the folder it is in),
   *  shown in the list so Open this folder opens it. */
  private async goToCopiedFolder() {
    const copied = await api.clipboardPaths().catch(() => []);
    const first = copied[0];
    if (!first) {
      this.setMessage("Nothing to paste - copy a folder in File Explorer, or its path.", true);
      return;
    }
    await this.goToFolder(first.folder ? first.path : first.path.replace(/[\\/][^\\/]*$/, ""));
  }

  /** Show a folder given as text (quotes and all) in the list. */
  private async goToFolder(text: string) {
    let folder: string | null = null;
    try {
      folder = await api.folderPath(text);
    } catch {
      folder = null;
    }
    if (!folder) {
      this.setMessage(`There is no folder at ${text.replace(/^["']|["']$/g, "")}. Check the path and try again.`, true);
      return;
    }
    await this.navigate(folder);
  }

  /** A pasted or typed path: Open opens that folder as the project; New
   *  project goes into it, as the place the project will be made. */
  private async goToAddress() {
    const typed = this.addressInput.value.trim();
    if (!typed) return;
    let folder: string | null = null;
    try {
      folder = await api.folderPath(typed);
    } catch {
      folder = null;
    }
    if (!folder) {
      this.setMessage(`There is no folder at ${typed.replace(/^["']|["']$/g, "")}. Check the path and try again.`, true);
      this.addressInput.focus();
      return;
    }
    if (this.mode === "open") {
      this.onOpen(folder);
      this.close();
      return;
    }
    await this.navigate(folder);
    this.nameInput.focus();
  }

  /** The Windows folder picker: in Open it opens the folder chosen; in New
   *  project it picks where the project goes. */
  private async pickWithWindows() {
    try {
      const picked = await api.pickFolder(
        this.mode === "create" ? "Where should the new project go?" : "Open a project folder",
        this.listing?.path ?? null
      );
      if (!picked) {
        this.setMessage("No folder was chosen.");
        return;
      }
      if (this.mode === "open") {
        this.onOpen(picked);
        this.close();
        return;
      }
      await this.navigate(picked);
    } catch (error) {
      this.setMessage(String(error), true);
    }
  }

  private async primary() {
    if (!this.listing) return;
    if (this.mode === "create") {
      const name = this.nameInput.value.trim();
      if (!name) {
        this.setMessage("Type a project name.", true);
        this.nameInput.focus();
        return;
      }
      // An "already there" answer is left to the create step, which offers to
      // open that folder instead; anything Windows refuses stops here.
      const problem = await this.checkName();
      if (problem && !problem.startsWith("A folder named")) {
        this.nameInput.focus();
        return;
      }
      this.onCreate(this.listing.path, name);
      this.close();
      return;
    }
    this.onOpen(this.listing.path);
    this.close();
  }
}
