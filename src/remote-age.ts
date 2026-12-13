// How late a phone's command may still run.
//
// A screen command (a tap, a scroll, a preview action, the start of phone
// control) acts on what the screen showed when it was sent. Run late - say the
// computer slept and woke - it lands on whatever is there now, so it is
// dropped instead. Other kinds keep the 30-minute catch-up in remote.ts.

export const SCREEN_MAX_AGE_MS = 15_000;
/** Without the server's time, a looser limit, so a desk clock a little off refuses nothing fresh. */
export const DESK_CLOCK_MAX_AGE_MS = 5 * 60_000;

/**
 * Whether a command waited too long to run. `createdAt` and `serverNow` are
 * both the database's clock (created_at, and the delivered_at the claim
 * trigger stamps), so a desk clock that is off cannot stretch the window.
 * `deskNow` only stands in when the server gave no time.
 */
export function sentTooLongAgo(
  kind: string,
  createdAt: string | null | undefined,
  serverNow: string | null | undefined,
  deskNow = Date.now()
): boolean {
  if (kind !== "screen") return false;
  const sent = Date.parse(createdAt ?? "");
  // No send time: refuse rather than guess, a stale tap is the worse outcome.
  if (!Number.isFinite(sent)) return true;
  const now = Date.parse(serverNow ?? "");
  if (Number.isFinite(now)) return now - sent > SCREEN_MAX_AGE_MS;
  // No server time (the claim trigger is not on this database yet): the desk
  // clock may be off by minutes, so only a clearly stale command is refused.
  return deskNow - sent > DESK_CLOCK_MAX_AGE_MS;
}
