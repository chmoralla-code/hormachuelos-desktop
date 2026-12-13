import type { ConnectorCatalogEntry, ConnectorStatus } from "../ipc";

/** How many connectors from the gallery the Connectors menu offers before "Manage connectors". */
export const OFFERED_CONNECTORS = 4;

/**
 * What the composer's Connectors menu lists, from the added connectors and
 * the gallery: the ones added (each with its switch) under Connected, then
 * the ones that still need a sign-in and a few from the gallery not added yet
 * under Not connected. Kept free of the DOM, so its test runs under plain node.
 */
export function connectorSections(
  added: ConnectorStatus[],
  catalog: ConnectorCatalogEntry[],
  offered = OFFERED_CONNECTORS
): { connected: ConnectorStatus[]; signIn: ConnectorStatus[]; gallery: ConnectorCatalogEntry[] } {
  const taken = new Set(added.map((connector) => connector.catalog));
  return {
    connected: added.filter((connector) => connector.state !== "signin"),
    signIn: added.filter((connector) => connector.state === "signin"),
    gallery: catalog.filter((entry) => entry.id !== "custom" && !taken.has(entry.id)).slice(0, offered)
  };
}

/**
 * What the Chat side's Connectors menu lists: the added connectors made from
 * a gallery entry Chat may use (`chatIds`) or added by hand, and only those
 * gallery entries. Chat runs use just their tools that only read.
 */
export function chatConnectors(
  added: ConnectorStatus[],
  catalog: ConnectorCatalogEntry[],
  chatIds: readonly string[]
): { added: ConnectorStatus[]; catalog: ConnectorCatalogEntry[] } {
  return {
    added: added.filter((connector) => chatIds.includes(connector.catalog) || connector.catalog.startsWith("custom")),
    catalog: catalog.filter((entry) => chatIds.includes(entry.id))
  };
}

/** The second line a connected row needs, or none when it is simply on or off. */
export function connectorDetail(connector: ConnectorStatus): string | undefined {
  if (!connector.enabled) return undefined;
  if (connector.state === "starting") return "Connecting…";
  if (connector.state === "error") return "Not working - open Manage connectors";
  return undefined;
}

/** How many connectors are on: switched on and not waiting for a sign-in. */
export function connectorsOn(added: ConnectorStatus[]): number {
  return added.filter((connector) => connector.enabled && connector.state !== "signin").length;
}
