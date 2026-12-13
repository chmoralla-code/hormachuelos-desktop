// The Computers page's live pictures: each paired PC's main screen, small and
// every 2 s, only while the page is open. The PC side is the "peek" part of
// src/screen-share.ts: a `screen` command starts it, a hello every few seconds
// keeps it, "peek-bye" (or silence) ends it.
import { cloud, sendCommand, type Pairing } from "./cloud";
import { PeekParts, type Peek } from "./peek-parts";

export type { Peek };

/** Hello this often; ask again when no picture came for this long. */
const HELLO_MS = 4_000;
const RETRY_MS = 9_000;
/**
 * Glance at every computer in `list` until the returned stop is called.
 * `isPrivate` says whether that PC's live channels are private (0.2.102 on).
 * The stop resolves once the channels are gone: the full view of the same PC
 * shares its channel name, so it opens only after that.
 */
export function watchPeeks(
  list: { pairing: Pairing; isPrivate: boolean }[],
  paint: (desktopId: string, peek: Peek) => void
): () => Promise<void> {
  const stops = list.map(({ pairing, isPrivate }) => {
    const joined = new PeekParts();
    let lastAt = 0;
    let askedAt = 0;
    const ask = (): void => {
      askedAt = Date.now();
      void sendCommand(pairing, "screen", null, { action: "peek" }).catch(() => {});
    };
    const channel = cloud.channel(
      `remote-screen-${pairing.desktopId}`,
      isPrivate ? { config: { private: true } } : undefined
    );
    channel
      .on("broadcast", { event: "peek" }, (message) => {
        const peek = joined.take(message.payload);
        if (!peek) return;
        lastAt = Date.now();
        paint(pairing.desktopId, peek);
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") ask();
      });
    const timer = window.setInterval(() => {
      // A phone in the pocket stops saying hello, so the PC stops sending.
      if (document.hidden) return;
      void channel.send({ type: "broadcast", event: "peek-viewer", payload: { at: Date.now() } });
      if (Date.now() - Math.max(lastAt, askedAt) > RETRY_MS) ask();
    }, HELLO_MS);
    return async (): Promise<void> => {
      window.clearInterval(timer);
      await Promise.race([
        channel.send({ type: "broadcast", event: "peek-bye", payload: {} }).catch(() => undefined),
        new Promise((done) => window.setTimeout(done, 400))
      ]);
      await cloud.removeChannel(channel).catch(() => undefined);
    };
  });
  let stopped: Promise<void> | null = null;
  return () => (stopped ??= Promise.all(stops.map((stop) => stop())).then(() => undefined));
}
