// Phone access → "Bridge messages from my phone": whether the paired phone may
// type into Bridge chats. Off until the person turns it on here, at the
// computer; while off the phone only watches Bridge chats, as before.

const SETTING_KEY = "hm.phoneBridge";

let listener: (() => void) | null = null;

export function phoneBridgeAllowed(): boolean {
  try {
    return localStorage.getItem(SETTING_KEY) === "on";
  } catch {
    return false;
  }
}

export function setPhoneBridgeAllowed(on: boolean): void {
  try {
    localStorage.setItem(SETTING_KEY, on ? "on" : "off");
  } catch {
    /* private mode: the switch lasts for this window */
  }
  listener?.();
}

/** Called after the switch moves, so the phone hears about it at once. */
export function onPhoneBridgeSetting(next: () => void): void {
  listener = next;
}
