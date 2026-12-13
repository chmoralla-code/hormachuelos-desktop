import type { Session } from "@supabase/supabase-js";
import { startDeviceLogin, pollDeviceLogin } from "../cloud";
import { icon } from "./icons";

/** The letter on the avatar: the first one of the address, upper-cased. */
function accountInitial(email: string): string {
  const match = email.match(/[a-z0-9]/i);
  return match ? match[0].toUpperCase() : "?";
}

/**
 * The account block in the sidebar: the same login as the website, so the plan
 * and the usage recorded here show up on the account page too.
 */
export class AccountPanel {
  node: HTMLElement;
  private whenOut: HTMLElement;
  private whenIn: HTMLElement;
  private avatarEl: HTMLElement;
  private emailEl: HTMLElement;
  private statusEl: HTMLElement;
  private signOutBtn: HTMLButtonElement;
  private signedIn = false;
  private handlers: {
    onLogin: () => void;
    onLogout: () => Promise<void>;
  };

  constructor(handlers: { onLogin: () => void; onLogout: () => Promise<void> }) {
    this.handlers = handlers;
    this.node = document.createElement("section");
    this.node.className = "account-panel";

    const head = document.createElement("div");
    head.className = "account-head";
    head.appendChild(icon("user", 14));
    const title = document.createElement("span");
    title.className = "account-title";
    title.textContent = "Account";
    head.appendChild(title);
    this.signOutBtn = document.createElement("button");
    this.signOutBtn.type = "button";
    this.signOutBtn.className = "account-icon-btn";
    this.signOutBtn.title = "Sign out";
    this.signOutBtn.appendChild(icon("logout", 14));
    this.signOutBtn.hidden = true;
    this.signOutBtn.addEventListener("click", () => void this.signOut());
    head.appendChild(this.signOutBtn);
    this.node.appendChild(head);

    this.whenOut = document.createElement("div");
    this.whenOut.className = "account-when-out";
    const login = document.createElement("button");
    login.type = "button";
    login.className = "account-login";
    login.textContent = "Log in to sync";
    login.addEventListener("click", () => this.handlers.onLogin());
    this.whenOut.appendChild(login);
    const hint = document.createElement("p");
    hint.className = "account-hint";
    hint.textContent =
      "The same account as the website - plan and usage stay in sync.";
    this.whenOut.appendChild(hint);
    this.node.appendChild(this.whenOut);

    this.whenIn = document.createElement("div");
    this.whenIn.className = "account-when-in";
    this.whenIn.hidden = true;
    // The signed-in account reads as one card: avatar, address, and the plan
    // line under it, so who is here and what they are on shows at a glance.
    const card = document.createElement("div");
    card.className = "account-card";
    this.avatarEl = document.createElement("span");
    this.avatarEl.className = "account-avatar";
    const id = document.createElement("div");
    id.className = "account-id";
    this.emailEl = document.createElement("div");
    this.emailEl.className = "account-email";
    this.statusEl = document.createElement("div");
    this.statusEl.className = "account-status";
    id.appendChild(this.emailEl);
    id.appendChild(this.statusEl);
    card.appendChild(this.avatarEl);
    card.appendChild(id);
    this.whenIn.appendChild(card);
    this.node.appendChild(this.whenIn);

    this.setSession(null);
  }

  setSession(session: Session | null) {
    this.signedIn = session !== null;
    this.whenIn.hidden = !this.signedIn;
    this.whenOut.hidden = this.signedIn;
    this.signOutBtn.hidden = !this.signedIn;
    if (session) {
      const email = session.user.email ?? "Signed in";
      this.emailEl.textContent = email;
      this.emailEl.title = email;
      this.avatarEl.textContent = accountInitial(email);
      this.statusEl.textContent = "Synced";
    }
  }

  /** The account status line, e.g. "Pro plan - synced" or "No plan yet". */
  setPlanStatus(text: string) {
    this.statusEl.textContent = text;
  }

  private async signOut() {
    this.signOutBtn.disabled = true;
    try {
      await this.handlers.onLogout();
    } finally {
      this.signOutBtn.disabled = false;
      this.setSession(null);
    }
  }
}

/**
 * The sign-in screen: the account owner approves this PC on the website.
 *
 * No password is typed into the app. It asks the server for a code, shows it,
 * and opens hormachuelos.com in the browser. The page there authorizes the PC
 * for whichever account is signed in - and nobody can authorize without an
 * account - so the app comes back signed in as that account, with that
 * account's plan and usage.
 */
export function openAccountModal(handlers: {
  onSignedIn: () => void;
  openExternal: (url: string) => void;
  /** Open the website's register page first (the cover's Register): it
   *  creates the account and goes on to approve this PC with the same code. */
  register?: boolean;
}): void {
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";

  // The same paper, serif and orange as the cover page, so signing in reads as
  // one moment from the cover through to the welcome.
  const modal = document.createElement("div");
  modal.className = "modal account-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "account-modal-title");

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "account-modal-close";
  closeBtn.title = "Close";
  closeBtn.setAttribute("aria-label", "Close");
  closeBtn.appendChild(icon("x", 16));
  modal.appendChild(closeBtn);

  const header = document.createElement("div");
  header.className = "account-modal-head";
  const mark = document.createElement("div");
  mark.className = "account-modal-mark";
  mark.textContent = "H";
  mark.setAttribute("aria-hidden", "true");
  const title = document.createElement("h2");
  title.id = "account-modal-title";
  title.textContent = handlers.register ? "Create your account" : "Log in";
  const lead = document.createElement("p");
  lead.className = "account-modal-lead";
  lead.textContent = handlers.register
    ? "Register on hormachuelos.com, then approve this PC."
    : "Approve this PC from your browser.";
  header.append(mark, title, lead);
  modal.appendChild(header);

  const body = document.createElement("div");
  body.className = "account-device";
  modal.appendChild(body);

  const msg = document.createElement("p");
  msg.className = "account-msg";
  msg.setAttribute("role", "status");
  modal.appendChild(msg);

  const hint = document.createElement("p");
  hint.className = "account-modal-foot";
  hint.appendChild(icon("shield", 13));
  const hintText = document.createElement("span");
  hintText.textContent = "You sign in on hormachuelos.com. The app never sees your password.";
  hint.appendChild(hintText);
  modal.appendChild(hint);

  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  // Until the server answers with a code.
  const loading = document.createElement("div");
  loading.className = "account-loading";
  loading.textContent = "Getting a code…";
  body.appendChild(loading);

  let stopped = false;
  let deviceCode = "";
  let timer: number | undefined;

  const stop = () => {
    stopped = true;
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  };

  const close = () => {
    stop();
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };

  closeBtn.addEventListener("click", close);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
  document.addEventListener("keydown", onKey, true);

  const show = (text: string, kind: "bad" | "good" | "plain") => {
    msg.textContent = text;
    msg.className = `account-msg${kind === "plain" ? "" : ` ${kind}`}`;
    // A refusal or an expired code ends the wait.
    if (kind === "bad") body.querySelector(".account-waiting")?.remove();
  };

  /** The code, big enough to read off the screen and type into the browser. */
  function paintCode(code: string, pageUrl: string) {
    body.innerHTML = "";

    const steps = document.createElement("ol");
    steps.className = "account-steps";
    const stepTexts = handlers.register
      ? ["Your browser has opened hormachuelos.com", "Create your account there", "Type the code below on that page, then approve"]
      : ["Your browser has opened hormachuelos.com", "Sign in there, or create an account", "Type the code below on that page, then approve"];
    for (const text of stepTexts) {
      const item = document.createElement("li");
      item.textContent = text;
      steps.appendChild(item);
    }

    const codeRow = document.createElement("div");
    codeRow.className = "account-code";
    const codeText = document.createElement("span");
    codeText.className = "account-code-text";
    codeText.textContent = code;
    codeText.setAttribute("aria-label", `Code ${code.split("").join(" ")}`);
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "account-code-copy";
    copy.title = "Copy the code";
    copy.setAttribute("aria-label", "Copy the code");
    copy.appendChild(icon("copy", 15));
    copy.addEventListener("click", () => {
      void navigator.clipboard?.writeText(code).then(() => {
        copy.replaceChildren(icon("check", 15));
        copy.classList.add("is-done");
        window.setTimeout(() => {
          copy.replaceChildren(icon("copy", 15));
          copy.classList.remove("is-done");
        }, 1600);
      }).catch(() => {});
    });
    codeRow.append(codeText, copy);

    const waiting = document.createElement("div");
    waiting.className = "account-waiting";
    const dot = document.createElement("span");
    dot.className = "account-waiting-dot";
    const waitingText = document.createElement("span");
    waitingText.textContent = "Waiting for you to approve…";
    waiting.append(dot, waitingText);

    const again = document.createElement("button");
    again.type = "button";
    again.className = "account-again";
    again.appendChild(icon("globe", 15));
    const againText = document.createElement("span");
    againText.textContent = "Open the page again";
    again.appendChild(againText);
    again.addEventListener("click", () => handlers.openExternal(pageUrl));

    body.append(steps, codeRow, waiting, again);
  }

  function authorizeUrl(code: string): string {
    return `https://hormachuelos.com/authorize.html?code=${encodeURIComponent(code)}`;
  }

  /** Ask the server whether the browser has approved this PC yet. */
  async function wait(intervalSeconds: number) {
    if (stopped) return;
    try {
      const result = await pollDeviceLogin(deviceCode);
      if (stopped) return;
      if (result.status === "approved") {
        stop();
        close();
        handlers.onSignedIn();
        return;
      }
      if (result.status === "denied") {
        stop();
        show("The authorization was denied. Nothing was shared.", "bad");
        return;
      }
      if (result.status === "expired" || result.status === "consumed" || result.status === "unknown") {
        stop();
        show("That code is no longer valid. Close this and click Log in again.", "bad");
        return;
      }
      // Still waiting: clear any hiccup line left over from an earlier check.
      if (msg.textContent) show("", "plain");
    } catch (error) {
      if (stopped) return;
      // A hiccup is not a failure - the next check may well go through - so
      // the line stays calm and the loop keeps asking.
      show(error instanceof Error ? error.message : String(error), "plain");
    }
    timer = window.setTimeout(() => void wait(intervalSeconds), Math.max(2, intervalSeconds) * 1000);
  }

  void (async () => {
    try {
      const started = await startDeviceLogin();
      if (stopped) return;
      deviceCode = started.device_code;
      const pageUrl = handlers.register
        ? `https://hormachuelos.com/register.html?next=authorize&code=${encodeURIComponent(started.user_code)}`
        : authorizeUrl(started.user_code);
      paintCode(started.user_code, pageUrl);
      handlers.openExternal(pageUrl);
      timer = window.setTimeout(() => void wait(started.interval), started.interval * 1000);
    } catch (error) {
      loading.remove();
      show(error instanceof Error ? error.message : String(error), "bad");
    }
  })();
}