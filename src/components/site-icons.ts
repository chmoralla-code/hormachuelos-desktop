/**
 * The sites a web search found, for the small logos beside its sticker.
 *
 * Read from the step's result text with a pattern rather than as JSON: the
 * chat keeps only the first few thousand characters of a result, so a long one
 * arrives cut and no longer parses, yet its first links are whole.
 */
export function resultHosts(detail: string | undefined, limit = 3): string[] {
  const hosts: string[] = [];
  if (!detail) return hosts;
  for (const match of detail.matchAll(/"url":\s*"(https?:\/\/[^"\\\s]+)"/g)) {
    let host: string;
    try {
      host = new URL(match[1]).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      continue;
    }
    if (!/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(host) || hosts.includes(host)) continue;
    hosts.push(host);
    if (hosts.length >= limit) break;
  }
  return hosts;
}
