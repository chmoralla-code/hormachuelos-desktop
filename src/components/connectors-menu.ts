import { api, type ConnectorCatalogEntry, type ConnectorStatus } from "../ipc";
import { connectorMark } from "./connector-logos";
import { chatConnectors, connectorDetail, connectorSections, connectorsOn } from "./connector-sections";
import { icon } from "./icons";
import { showRichMenu, type RichMenuEntry } from "./rich-menu";

/** Where a connect or sign-in goes on from the menu: Customize, on its Connectors tab. */
export type ConnectTarget = { catalog: string } | { id: string; name: string };

export interface ConnectorsMenuHooks {
  /** Open Connectors, starting the connect or sign-in for one when given. */
  manage(target?: ConnectTarget): void;
  /** Say that something did not work. */
  fail(message: string): void;
}

/** A row's logo: the connector's own mark, or its first letter on a tile. */
function logo(catalog: string, name: string): Pick<Extract<RichMenuEntry, { label: string }>, "mark" | "badge"> {
  const mark = connectorMark(catalog);
  return mark ? { mark } : { badge: name };
}

/**
 * The Connectors button, first on the line under the message box: how many
 * are on, and a menu of the connected ones (each with its switch) and the
 * ones not connected yet (each with Connect or Sign in). The Chat side's
 * lists only the connectors Chat may use.
 */
export class ConnectorsMenu {
  node: HTMLButtonElement;
  private count: HTMLElement;
  private added: ConnectorStatus[] = [];
  private chatIds?: Promise<string[]>;

  constructor(private hooks: ConnectorsMenuHooks, private forChat = false) {
    this.node = document.createElement("button");
    this.node.type = "button";
    this.node.className = forChat ? "connectors-btn for-chat" : "connectors-btn";
    this.node.title = "Connectors";
    this.count = document.createElement("span");
    this.count.className = "connectors-count";
    this.node.append(icon("plug", 13), "Connectors", this.count);
    this.node.addEventListener("click", (event) => {
      event.stopPropagation();
      void this.open();
    });
  }

  /** Read the added connectors again and show how many are on. */
  async refresh() {
    try {
      this.added = (await this.listed(await api.connectorsList(), [])).added;
    } catch {
      return;
    }
    this.paintCount();
  }

  /** What this menu lists of the added connectors and the gallery: on Chat, only what Chat may use. */
  private async listed(added: ConnectorStatus[], catalog: ConnectorCatalogEntry[]) {
    if (!this.forChat) return { added, catalog };
    this.chatIds ??= api.connectorsForChat().catch(() => [] as string[]);
    return chatConnectors(added, catalog, await this.chatIds);
  }

  private paintCount() {
    const on = connectorsOn(this.added);
    this.count.textContent = on > 0 ? `${on} on` : "";
    this.node.setAttribute("aria-label", on > 0 ? `Connectors, ${on} on` : "Connectors");
  }

  private async setEnabled(connector: ConnectorStatus) {
    const on = !connector.enabled;
    try {
      await api.connectorsSetEnabled(connector.id, on);
      connector.enabled = on;
      this.paintCount();
    } catch (error) {
      this.hooks.fail(`Could not turn ${connector.name} ${on ? "on" : "off"}: ${String(error)}`);
    }
  }

  private async open() {
    const [list, catalog] = await Promise.all([
      api.connectorsList().catch(() => this.added),
      api.connectorsCatalog().catch(() => [] as ConnectorCatalogEntry[])
    ]);
    const shown = await this.listed(list, catalog);
    this.added = shown.added;
    this.paintCount();
    // Chat's short list is offered whole: Manage connectors shows every connector, Code's too.
    const offered = this.forChat ? shown.catalog.length : undefined;
    const { connected, signIn, gallery } = connectorSections(shown.added, shown.catalog, offered);
    const entries: RichMenuEntry[] = [];
    if (connected.length > 0) {
      entries.push({ heading: "Connected" });
      for (const connector of connected) {
        entries.push({
          label: connector.name,
          detail: connectorDetail(connector),
          ...logo(connector.catalog, connector.name),
          toggle: connector.enabled,
          run: () => void this.setEnabled(connector)
        });
      }
    }
    if (signIn.length > 0 || gallery.length > 0) {
      entries.push({ heading: "Not connected" });
      for (const connector of signIn) {
        entries.push({
          label: connector.name,
          ...logo(connector.catalog, connector.name),
          action: "Sign in",
          run: () => this.hooks.manage({ id: connector.id, name: connector.name })
        });
      }
      for (const entry of gallery) {
        entries.push({
          label: entry.name,
          ...logo(entry.id, entry.name),
          action: "Connect",
          run: () => this.hooks.manage({ catalog: entry.id })
        });
      }
    }
    if (entries.length > 0) entries.push({ divider: true });
    entries.push({ label: "Manage connectors", icon: "settings", run: () => this.hooks.manage() });
    const rect = this.node.getBoundingClientRect();
    showRichMenu(rect.left, rect.top - 6, entries, "Connectors", true, this.node);
  }
}
