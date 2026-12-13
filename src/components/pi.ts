import { api, type PiCatalog, type PiStatus } from "../ipc";
import { icon } from "./icons";

/** 866318 downloads reads better as 866k, and stays honest. */
function formatDownloads(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${Math.round(count / 1_000)}k`;
  return String(count);
}

export class PiPanel {
  node: HTMLElement;
  private statusBar: HTMLElement;
  private installedBox: HTMLElement;
  private recommendedBox: HTMLElement;
  private catalogLabel: HTMLElement;
  private installAllBtn: HTMLButtonElement;
  private sourceInput: HTMLInputElement;
  private message: HTMLElement;
  private busy = false;
  private catalog: PiCatalog | null = null;
  private catalogError = false;
  /** Names the engine reported as installed, from the last status check. */
  private installedNames = new Set<string>();

  constructor() {
    this.node = document.createElement("div");
    this.node.className = "pi-panel";

    const header = document.createElement("div");
    header.className = "pi-header";
    header.appendChild(icon("spark", 14));
    const title = document.createElement("span");
    title.className = "pi-title";
    title.textContent = "Hormachuelos";
    header.appendChild(title);
    const refresh = document.createElement("button");
    refresh.className = "icon-btn pi-refresh";
    refresh.title = "Refresh";
    refresh.appendChild(icon("refresh", 13));
    refresh.addEventListener("click", () => void this.refresh());
    header.appendChild(refresh);
    this.node.appendChild(header);

    this.statusBar = document.createElement("div");
    this.statusBar.className = "pi-status";
    this.node.appendChild(this.statusBar);

    const installedLabel = document.createElement("div");
    installedLabel.className = "pi-section";
    installedLabel.textContent = "Installed packages";
    this.node.appendChild(installedLabel);
    this.installedBox = document.createElement("div");
    this.installedBox.className = "pi-list";
    this.node.appendChild(this.installedBox);

    const installRow = document.createElement("div");
    installRow.className = "pi-install-row";
    this.sourceInput = document.createElement("input");
    this.sourceInput.className = "text-input";
    this.sourceInput.placeholder = "npm package, git source, or name";
    this.sourceInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void this.install(this.sourceInput.value);
      }
    });
    const installButton = document.createElement("button");
    installButton.className = "btn primary pi-install-btn";
    installButton.textContent = "Install";
    installButton.addEventListener("click", () => void this.install(this.sourceInput.value));
    installRow.appendChild(this.sourceInput);
    installRow.appendChild(installButton);
    this.node.appendChild(installRow);
    this.message = document.createElement("div");
    this.message.className = "pi-message";
    this.node.appendChild(this.message);

    const recommendedLabel = document.createElement("div");
    recommendedLabel.className = "pi-section";
    this.catalogLabel = recommendedLabel;
    const installAll = document.createElement("button");
    installAll.className = "btn pi-install-all";
    installAll.textContent = "Install all";
    installAll.title = "Install every package below that is not installed yet";
    installAll.hidden = true;
    installAll.addEventListener("click", () => void this.installAll());
    this.installAllBtn = installAll;
    const catalogHead = document.createElement("div");
    catalogHead.className = "pi-section pi-section-head";
    catalogHead.appendChild(recommendedLabel);
    catalogHead.appendChild(installAll);
    this.node.appendChild(catalogHead);
    this.recommendedBox = document.createElement("div");
    this.recommendedBox.className = "pi-list";
    this.node.appendChild(this.recommendedBox);
  }

  async refresh() {
    if (this.busy) return;
    this.setBusy(true, "Checking packages...");
    try {
      if (!this.catalog && !this.catalogError) {
        try {
          const catalog = await api.piCatalog();
          this.catalog = catalog;
          this.catalogLabel.textContent = `Most downloaded - ${catalog.snapshot}`;
        } catch (error) {
          this.catalogError = true;
          this.catalogLabel.textContent = "Most downloaded";
          this.setMessage(`Could not read the catalog: ${String(error)}`, true);
        }
      }
      const status = await api.piStatus();
      this.render(status);
      // A status error is meaningful (for example a failed package probe), so
      // only clear the message line when the check came back clean.
      if (!status.error || !status.installed) this.setMessage("");
    } catch (error) {
      this.setMessage(`Could not check the engine: ${String(error)}`, true);
    } finally {
      this.setBusy(false);
    }
  }

  private render(status: PiStatus) {
    this.statusBar.innerHTML = "";
    if (status.installed) {
      this.statusBar.appendChild(icon("check", 13));
      const span = document.createElement("span");
      span.textContent = `Engine ${status.version ?? "installed"}`;
      this.statusBar.appendChild(span);
      const count = document.createElement("span");
      count.className = "pi-count";
      count.textContent = `${status.packages.length} package${status.packages.length === 1 ? "" : "s"}`;
      this.statusBar.appendChild(count);
    } else {
      this.statusBar.appendChild(icon("x", 13));
      const span = document.createElement("span");
      span.textContent = "Engine not installed";
      this.statusBar.appendChild(span);
    }

    this.installedBox.innerHTML = "";
    // A missing engine is a state, not an error: its message is a developer
    // install command, so it stays out of the panel.
    if (status.error && status.installed) this.setMessage(status.error, true);
    if (status.packages.length === 0) {
      const note = document.createElement("div");
      note.className = "empty-note";
      note.textContent = status.installed
        ? "No packages installed."
        : "Packages need the HORMACHUELOS engine, which is not on this PC.";
      this.installedBox.appendChild(note);
    } else {
      for (const pkg of status.packages) {
        const row = document.createElement("div");
        row.className = "pi-row";
        const name = document.createElement("span");
        name.className = "pi-name";
        name.textContent = pkg.name;
        name.title = pkg.path ?? pkg.source;
        row.appendChild(name);
        if (pkg.filtered) {
          const tag = document.createElement("span");
          tag.className = "pi-tag";
          tag.textContent = "filtered";
          row.appendChild(tag);
        }
        const remove = document.createElement("button");
        remove.className = "icon-btn pi-remove";
        remove.title = "Remove package";
        remove.appendChild(icon("trash", 12));
        remove.addEventListener("click", () => void this.remove(pkg.source));
        row.appendChild(remove);
        this.installedBox.appendChild(row);
      }
    }

    this.renderRecommended(status.packages.map((pkg) => pkg.name));
  }

  private renderRecommended(installedNames: string[]) {
    this.recommendedBox.innerHTML = "";
    const installed = new Set(installedNames);
    this.installedNames = installed;
    const entries = this.catalog?.packages ?? [];
    const missing = entries.filter((entry) => !installed.has(entry.name));
    // The batch button only appears when it would actually install something.
    this.installAllBtn.hidden = missing.length === 0;
    this.installAllBtn.textContent =
      missing.length === entries.length ? "Install all" : `Install ${missing.length} more`;

    if (entries.length === 0) {
      const note = document.createElement("div");
      note.className = "empty-note";
      note.textContent = "The catalog is unavailable.";
      this.recommendedBox.appendChild(note);
      return;
    }

    for (const option of entries) {
      const row = document.createElement("div");
      row.className = "pi-row";
      const info = document.createElement("div");
      info.className = "pi-info";
      const nameRow = document.createElement("div");
      nameRow.className = "pi-name-row";
      const name = document.createElement("span");
      name.className = "pi-name";
      name.textContent = option.name;
      const downloads = document.createElement("span");
      downloads.className = "pi-downloads";
      downloads.textContent = `${formatDownloads(option.downloads)} downloads`;
      downloads.title = `${option.downloads.toLocaleString()} installs reported in the catalog`;
      nameRow.appendChild(name);
      nameRow.appendChild(downloads);
      const description = document.createElement("span");
      description.className = "pi-desc";
      description.textContent = option.summary;
      info.appendChild(nameRow);
      info.appendChild(description);
      row.appendChild(info);

      if (installed.has(option.name)) {
        const done = document.createElement("span");
        done.className = "pi-tag ok";
        done.textContent = "installed";
        row.appendChild(done);
      } else {
        const add = document.createElement("button");
        add.className = "icon-btn pi-add";
        add.title = `Install ${option.name}`;
        add.appendChild(icon("plus", 12));
        add.addEventListener("click", () => void this.install(option.source));
        row.appendChild(add);
      }
      this.recommendedBox.appendChild(row);
    }
  }

  /** Install every catalog package that is not already present. */
  private async installAll() {
    if (this.busy) return;
    const installed = this.installedNames;
    const sources = this.catalogEntries()
      .filter((entry) => !installed.has(entry.name))
      .map((entry) => entry.source);
    if (sources.length === 0) return;

    this.setBusy(true, `Installing ${sources.length} packages...`);
    try {
      const { results } = await api.piInstallMany(sources);
      const failed = results.filter((result) => !result.ok);
      if (failed.length === 0) {
        this.setMessage(`Installed ${results.length} packages.`, false);
      } else {
        this.setMessage(
          `Installed ${results.length - failed.length} of ${results.length}. ` +
            `Failed: ${failed.map((r) => r.source).join(", ")}`,
          true
        );
      }
    } catch (error) {
      this.setMessage(`Install failed: ${String(error)}`, true);
    } finally {
      this.setBusy(false);
      await this.refresh();
    }
  }

  private catalogEntries() {
    return this.catalog?.packages ?? [];
  }

  private async install(rawSource: string) {
    const source = rawSource.trim();
    if (!source || this.busy) return;
    this.setBusy(true, `Installing ${source}...`);
    try {
      await api.piInstall(source);
      this.sourceInput.value = "";
      this.setMessage(`Installed ${source}.`, false);
    } catch (error) {
      this.setMessage(`Install failed: ${String(error)}`, true);
    } finally {
      this.setBusy(false);
      await this.refresh();
    }
  }

  private async remove(source: string) {
    if (this.busy) return;
    this.setBusy(true, `Removing ${source}...`);
    try {
      await api.piRemove(source);
      this.setMessage(`Removed ${source}.`, false);
    } catch (error) {
      this.setMessage(`Remove failed: ${String(error)}`, true);
    } finally {
      this.setBusy(false);
      await this.refresh();
    }
  }

  private setBusy(busy: boolean, text?: string) {
    this.busy = busy;
    this.node.classList.toggle("busy", busy);
    if (text) this.setMessage(text, false);
  }

  private setMessage(text: string, isError = false) {
    this.message.textContent = text;
    this.message.classList.toggle("error", isError);
  }
}
