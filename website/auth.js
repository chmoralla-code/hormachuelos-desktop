// The public Supabase client for the Hormachuelos website.
//
// The URL and the publishable key below are meant to be public - they ship
// inside the page and are safe to expose. Never put the account-management
// token or the secret/service key in this file.
// Pinned: "@2" floated to whatever 2.x was newest, so a library release could
// change how sign-in links are read overnight, with nothing redeployed here.
// 2.118.0 is the version the site was already running when it was pinned.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/+esm";

export const SUPABASE_URL = "https://harkwgkotfovpsctoxuy.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_hniBYlS7ybGeu4qPQe7kUg_yGaxn5qc";

// The confirmation and sign-in links come back with the session in the URL
// fragment (the implicit flow), and the pages read it from there. Said
// outright, so it never depends on the library's default. The app's own
// "?code=" on authorize and register is a device code, not a sign-in code.
export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { flowType: "implicit", detectSessionInUrl: true, persistSession: true, autoRefreshToken: true },
});

/** Turns Supabase's raw messages into plain words anyone can act on. */
export function friendlyAuthError(error) {
  const raw = (error && error.message) || "";
  const message = raw.toLowerCase();

  if (message.includes("invalid login credentials"))
    return "Email or password is incorrect.";
  if (message.includes("email not confirmed"))
    return "Please confirm your email first - check your inbox for the link we sent you.";
  if (message.includes("too many") || message.includes("rate limit") || (error && error.status === 429))
    return "Too many attempts - please wait a minute and try again.";
  if (message.includes("password should be at least"))
    return "That password is too short - use at least 6 characters.";
  if (message.includes("invalid email") || message.includes("unable to validate email") || message.includes("is invalid"))
    return "That email address does not look right - please check it.";
  if (message.includes("already registered"))
    return "That email already has an account - log in instead.";
  if (message.includes("not enabled") || message.includes("unsupported provider"))
    return "That sign-in option is not switched on yet - use your email and password instead.";
  if (message.includes("failed to fetch") || message.includes("networkerror"))
    return "Can't reach the server - check your connection and try again.";

  return raw || "Something went wrong. Please try again.";
}

/**
 * Whether the server turned the session down, as opposed to not answering.
 * A stored session can outlive its welcome - signed out elsewhere, the account
 * removed, or minted before the project's signing keys changed - and the server
 * then refuses every call it makes. Being offline is not a refusal.
 */
export function isAuthRefusal(error) {
  if (!error) return false;
  const status = Number(error.status || error.code || 0);
  if (status === 401 || status === 403) return true;
  const message = String(error.message || "").toLowerCase();
  return (
    message.includes("jwt") ||
    message.includes("suitable key") ||
    message.includes("session") ||
    message.includes("sub claim") ||
    message.includes("log in or create an account first")
  );
}

/**
 * The session in this browser, confirmed with the server.
 *
 * getSession() only reads what this browser stored, so a dead session still
 * looks signed in: the pages skipped the form and sent people to an approve
 * page whose every check then failed. This asks the server, refreshes once if
 * the access token was turned down, and otherwise signs this browser out
 * (here only), so the visitor gets the form back instead of a dead end.
 * Offline keeps the stored session - a flaky connection signs nobody out.
 */
export async function liveSession() {
  let session = null;
  try {
    ({ data: { session } } = await supabase.auth.getSession());
  } catch (err) {
    return null;
  }
  if (!session) return null;

  const checked = await supabase.auth.getUser().catch((error) => ({ data: null, error }));
  if (!checked.error && checked.data && checked.data.user) {
    const { data } = await supabase.auth.getSession();
    return data.session || session;
  }
  if (!isAuthRefusal(checked.error)) return session;

  const refreshed = await supabase.auth.refreshSession().catch(() => null);
  if (refreshed && !refreshed.error && refreshed.data && refreshed.data.session) {
    const again = await supabase.auth.getUser().catch((error) => ({ error }));
    if (!again.error) return refreshed.data.session;
  }
  await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  return null;
}

/**
 * Absolute URL the confirmation link sends people back to.
 *
 * This is the address the confirmation email already returns to, so it stays
 * exactly as it is. A fresh confirmation then lands on account.html, which
 * hands the new account to the welcome screen - that page greets it and gives
 * it the free month of Plus. Pass true when the visitor came from the
 * free-trial button, so that errand survives the trip through the inbox.
 *
 * A PC waiting to be approved is another errand of the same kind: pass its
 * code and the link comes back carrying it, so the walk through the inbox
 * ends at the approve buttons instead of a page that never mentions the app.
 */
export function accountRedirectUrl(wantsTrial, authorizeCode) {
  const url = new URL("account.html", window.location.href);
  if (wantsTrial) url.searchParams.set("trial", "1");
  const code = (authorizeCode || "").trim().toUpperCase();
  if (code) {
    url.searchParams.set("next", "authorize");
    url.searchParams.set("code", code);
  }
  return url.href;
}

/**
 * Wires every show/hide eye button on the page.
 *
 * A button marks the field it belongs to with data-eye="<input id>". Clicking
 * it flips that input between password and text, swaps the eye icon for a
 * struck-through one, and updates the label so screen readers hear the change.
 */
export function wirePasswordToggles(root = document) {
  root.querySelectorAll("[data-eye]").forEach((button) => {
    const input = document.getElementById(button.dataset.eye);
    if (!input) return;

    const paint = (showing) => {
      input.type = showing ? "text" : "password";
      button.setAttribute("aria-pressed", showing ? "true" : "false");
      const label = showing ? "Hide password" : "Show password";
      button.setAttribute("aria-label", label);
      button.title = label;
    };

    paint(false);
    button.addEventListener("click", () => paint(input.type === "password"));
  });
}

// ── signing in through Google or GitHub ────────────────────────────────────

/**
 * Hands the visitor to a provider and gets them back.
 *
 * The account that returns is the same account the email form would have made:
 * the browser leaves for Google or GitHub, and Supabase brings it back to
 * `returnTo` holding a session. Every errand the page was carrying - a chosen
 * plan, the free month, a PC waiting to be authorized - rides along in that
 * URL, so the visitor resumes where they were instead of starting over.
 *
 * Returns the error when the hand-off could not be arranged, and null once the
 * browser has been sent on its way - the page is leaving, so only the caller's
 * error branch is left to matter.
 */
export async function signInWithProvider(provider, returnTo) {
  // A provider the project has not switched on does not fail politely: the
  // library hands back an authorize address without complaining, and that
  // address answers with a page of raw JSON. So ask first, and say it in words
  // rather than sending someone to that page. An answer we could not get
  // changes nothing - the hand-off goes ahead and reports for itself.
  const external = await enabledProviders();
  if (external && external[provider] !== true) {
    return new Error("That sign-in option is not enabled for this project yet");
  }

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: returnTo,
      // Ask for the address rather than letting the library navigate to it.
      // A provider that is not switched on answers with a page of raw JSON, and
      // that is no way to tell someone their button does not work; asking first
      // turns it into an error this page can put into words.
      skipBrowserRedirect: true,
      // Google would otherwise reuse whichever account the browser is already
      // signed into, which is the wrong choice for anyone with more than one.
      ...(provider === "google" ? { queryParams: { prompt: "select_account" } } : {}),
    },
  });
  if (error) return error;
  if (!data || !data.url) {
    return new Error("That sign-in option did not give us an address to go to.");
  }
  window.location.assign(data.url);
  return null;
}

/**
 * Which social sign-ins this project actually has switched on.
 *
 * Supabase holds the answer, so enabling a provider stays a dashboard change
 * and nothing in this repo has to be edited or redeployed to match it.
 * Returns null when the answer could not be had at all.
 */
async function enabledProviders() {
  try {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/settings`, {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY },
    });
    if (!response.ok) return null;
    const settings = await response.json();
    return settings && settings.external ? settings.external : null;
  } catch (err) {
    return null;
  }
}

// ── the notice that outlives the page it was made on ───────────────────────

/** Where a notice waits for the page that should show it. */
const FLASH_KEY = "horma-flash";

/**
 * Leaves a one-line notice for the next page.
 *
 * Signing in and signing out both end in a navigation, so a message about
 * either has nowhere to appear on the page that caused it: the form is already
 * gone by the time it would be needed. This parks the notice in session
 * storage - same tab, same origin, discarded with the tab - and the page the
 * visitor lands on picks it up. The signed-in landing pages carry it unread
 * until then, so it survives a hop in between.
 */
export function flash(message, kind = "good") {
  try {
    window.sessionStorage.setItem(FLASH_KEY, JSON.stringify({ message, kind }));
  } catch (err) {
    /* Storage blocked: the notice is a courtesy, never the outcome itself. */
  }
}

/** Shows, then clears, whatever the page before this one left behind. */
export function showFlash() {
  let pending = null;
  try {
    const raw = window.sessionStorage.getItem(FLASH_KEY);
    if (!raw) return null;
    // Read once and forget, so a back button cannot replay an old notice.
    window.sessionStorage.removeItem(FLASH_KEY);
    pending = JSON.parse(raw);
  } catch (err) {
    return null;
  }
  if (!pending || !pending.message) return null;
  return paintFlash(String(pending.message), pending.kind);
}

function paintFlash(message, kind) {
  const node = document.createElement("div");
  node.className = kind === "bad" ? "flash bad" : "flash";
  node.setAttribute("role", "status");
  node.setAttribute("aria-live", "polite");
  node.textContent = message;
  document.body.append(node);

  // A frame on, so the entry transition has a start to move away from.
  window.requestAnimationFrame(() => node.classList.add("in"));
  // Backstop: a page loaded in a background tab paints no frame, and the notice
  // would sit at zero opacity until it was taken away again.
  window.setTimeout(() => node.classList.add("in"), 60);

  window.setTimeout(() => {
    node.classList.remove("in");
    const drop = () => node.remove();
    node.addEventListener("transitionend", drop, { once: true });
    // Reduced motion, or a transition that never fires: do not strand it.
    window.setTimeout(drop, 600);
  }, 4200);

  return node;
}

/**
 * Shown on import, because the page that raised the notice is never the page
 * that shows it. Signing out lands on the home page, which reaches this module
 * only through the checkout script - so hanging this off the auth pages alone
 * would lose exactly the notice that started it.
 */
if (document.body) showFlash();
else document.addEventListener("DOMContentLoaded", () => showFlash());


// ── referral links ───────────────────────────────────────────────────────────
// A friend's link (hormachuelos.com/r/CODE, which lands on the sign-up page as
// ?ref=CODE) is remembered on this device, and claimed for the account as soon
// as one is signed in - right after signing up, or on a later visit. The
// database decides whether it counts (a new account, never the referrer's own,
// once); the 10% off then shows up at checkout by itself.

const REF_KEY = "horma-ref";
const REF_KEEP_MS = 30 * 24 * 3_600_000;

(function rememberReferral() {
  try {
    const code = new URLSearchParams(window.location.search).get("ref");
    if (code && /^[A-Za-z0-9]{3,16}$/.test(code)) {
      window.localStorage.setItem(REF_KEY, JSON.stringify({ code: code.toUpperCase(), at: Date.now() }));
    }
  } catch (err) {
    /* Storage blocked: the link just is not remembered. */
  }
})();

let claimingReferral = false;

async function claimReferral() {
  if (claimingReferral) return;
  let stored = null;
  try {
    stored = JSON.parse(window.localStorage.getItem(REF_KEY) || "null");
  } catch (err) {
    return;
  }
  if (!stored?.code) return;
  if (!(Date.now() - Number(stored.at) < REF_KEEP_MS)) {
    window.localStorage.removeItem(REF_KEY);
    return;
  }
  claimingReferral = true;
  try {
    const { data, error } = await supabase.rpc("claim_referral", { p_code: stored.code });
    // Any answer from the database is final (claimed, or not eligible); only a
    // failed request keeps the code for the next visit.
    if (!error) {
      window.localStorage.removeItem(REF_KEY);
      if (data?.ok) paintFlash(`Friend's invite applied: ${data.discount_pct}% off your first plan.`, "good");
    }
  } finally {
    claimingReferral = false;
  }
}

supabase.auth.onAuthStateChange((_event, session) => {
  if (session) window.setTimeout(() => void claimReferral(), 0);
});
