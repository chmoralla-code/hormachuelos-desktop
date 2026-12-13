// The account page's Free Haiku 5.5 card: today's free time (my_free_haiku()
// in the database) and, when the dashboard turns the human check on, the
// Cloudflare Turnstile box that unlocks it (edge function free-haiku-verify).

import { supabase } from "./auth.js?v=7";

// Cloudflare dashboard, Turnstile, the site's key (the public one). Empty
// keeps the box hidden; set the secret as TURNSTILE_SECRET_KEY on Supabase.
const TURNSTILE_SITE_KEY = "0x4AAAAAAF5ZrbK8mZdEMwOF";

const $ = (id) => document.getElementById(id);

/** 4,320,000 ms -> "1h 12m"; 2,520,000 -> "42m". */
function duration(ms) {
  const minutes = Math.max(0, Math.floor(Number(ms || 0) / 60000));
  const hours = Math.floor(minutes / 60);
  if (!hours) return `${minutes}m`;
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

/** 9,000,000 ms -> "2.5h". */
function hoursOf(ms) {
  const hours = Math.round((Number(ms || 0) / 3600000) * 10) / 10;
  return `${hours}h`;
}

function clock(iso) {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "midnight" : at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

let widgetShown = false;

function showTurnstile() {
  const box = $("fh-verify");
  if (!box || !TURNSTILE_SITE_KEY || widgetShown) return;
  widgetShown = true;
  box.hidden = false;
  const render = () => window.turnstile.render("#fh-turnstile", {
    sitekey: TURNSTILE_SITE_KEY,
    callback: async (token) => {
      const note = $("fh-verify-note");
      note.textContent = "Checking…";
      const { data, error } = await supabase.functions.invoke("free-haiku-verify", { body: { token } });
      if (error || !data?.ok) {
        note.textContent = "That did not go through - reload the page and try again.";
        return;
      }
      box.hidden = true;
      load();
    },
  });
  if (window.turnstile) return render();
  const script = document.createElement("script");
  script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  script.async = true;
  script.onload = render;
  document.head.appendChild(script);
}

async function load() {
  const card = $("fh-card");
  if (!card) return;
  const { data: session } = await supabase.auth.getSession();
  if (!session?.session) return;
  const { data, error } = await supabase.rpc("my_free_haiku", { p_device: null });
  if (error || !data || !data.enabled) {
    card.hidden = true;
    return;
  }
  const allowance = Number(data.allowance_ms || 0);
  // Paused, or no real inbox: none of the day's time can be used, whatever is left of it.
  const left = data.reason ? 0 : Number(data.remaining_ms || 0);
  const total = allowance + Number(data.bonus_ms || 0);
  card.hidden = false;
  $("fh-left").textContent = `${duration(left)} left`;
  $("fh-bar").style.width = `${total > 0 ? Math.min(100, Math.round((left / total) * 100)) : 0}%`;
  const back = clock(data.resets_at);
  const lines = {
    minutes: `Used up for today - comes back at ${back}.`,
    global: `Paused for today - comes back at ${back}.`,
    email: "Free Haiku needs a real email address - temporary inboxes cannot use it.",
    verify: TURNSTILE_SITE_KEY ? "Confirm you are human once to unlock it." : "Free Haiku is not available on this account yet.",
  };
  $("fh-reset").textContent = lines[data.reason]
    ?? `${hoursOf(allowance)} a day on your plan, free. Comes back in full at ${back}.`;
  if (data.reason === "verify") showTurnstile();
}

load();
