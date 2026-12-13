// The account page's Invite tab: the client's own link, share buttons, and how
// their referrals and credit stand (my_referral() in the database). Rewards are
// granted by the database when a friend's first payment is approved; this page
// only shows them.

import { supabase } from "./auth.js?v=7";

const SITE = "https://hormachuelos.com";

const $ = (id) => document.getElementById(id);

function peso(amount) {
  return `₱${Number(amount || 0).toLocaleString("en-PH")}`;
}

function day(iso) {
  return new Date(iso).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });
}

async function load() {
  const box = $("referral");
  if (!box) return;
  const { data: session } = await supabase.auth.getSession();
  if (!session?.session) return;
  const { data, error } = await supabase.rpc("my_referral");
  if (error || !data?.code) {
    $("ref-link").value = "Could not load your link - refresh to try again.";
    return;
  }

  const link = `${SITE}/r/${data.code}`;
  const rules = data.rules || {};
  const friendPct = rules.friend_discount_pct ?? 10;
  const referrerPct = rules.referrer_credit_pct ?? 20;
  $("ref-link").value = link;
  $("ref-joined").textContent = String(data.joined ?? 0);
  $("ref-rewarded").textContent = String(data.rewarded ?? 0);
  $("ref-earned").textContent = peso(data.earned_php);
  $("ref-credit").textContent = peso(data.credit_php);
  $("ref-expiry").textContent = data.next_expiry
    ? `Your oldest unused AI credit expires ${day(data.next_expiry)}. It is used automatically at checkout.`
    : data.credit_php > 0 ? "AI credit is used automatically at checkout." : "";
  // Four rows of zeros tell a new client nothing, so the numbers stay hidden
  // until there is something to count and a first-step note takes their place.
  const joined = Number(data.joined ?? 0);
  const rewarded = Number(data.rewarded ?? 0);
  const earned = Number(data.earned_php ?? 0);
  const credit = Number(data.credit_php ?? 0);
  const fresh = joined === 0 && rewarded === 0 && earned === 0 && credit === 0;
  const stats = $("ref-stats");
  const empty = $("ref-empty");
  if (stats) stats.hidden = fresh;
  if (empty) empty.hidden = !fresh;
  // The lead line states the same numbers as the rules note, so both read
  // from the live rules: changing the reward in the dashboard updates both.
  const leadEl = $("ref-lead");
  if (leadEl) {
    leadEl.textContent =
      `Share your link. Your friend gets ${friendPct}% off their first plan, ` +
      `and you get ${referrerPct}% of what they pay as AI credit for your next plan.`;
  }
  $("ref-rules").textContent =
    `How it works: your friend signs up with your link and gets ${friendPct}% off their first plan. ` +
    `When their payment goes through, you get ${referrerPct}% of it as AI credit ` +
    `(up to ${peso(rules.monthly_cap_php ?? 1000)} a month, valid ${rules.credit_days ?? 90} days, not convertible to cash). ` +
    `AI credit only pays for AI model plans: it comes off your next QR Ph payment, which always keeps at least ${peso(rules.min_charge_php ?? 20)} to pay.`;

  $("ref-copy").addEventListener("click", () => void copy(link, "Link copied!"));
}

// "Watch how Refer & earn works": the tutorial video, in a popup over the page.
const VIDEO = "media/refer-earn.mp4";
const POSTER = "media/refer-earn.jpg";
let player = null;

function closeVideo() {
  if (!player) return;
  player.querySelector("video")?.pause();
  player.classList.remove("is-in");
  document.documentElement.classList.remove("ref-video-open");
  const gone = player;
  player = null;
  setTimeout(() => gone.remove(), 220);
}

function openVideo() {
  if (player) return;
  player = document.createElement("div");
  player.className = "ref-video";
  player.setAttribute("role", "dialog");
  player.setAttribute("aria-modal", "true");
  player.setAttribute("aria-label", "How Refer & earn works");
  player.innerHTML = `
    <div class="ref-video-card">
      <button type="button" class="ref-video-x" aria-label="Close">✕</button>
      <video src="${VIDEO}" poster="${POSTER}" controls playsinline preload="auto"></video>
    </div>`;
  document.body.appendChild(player);
  document.documentElement.classList.add("ref-video-open");
  requestAnimationFrame(() => player?.classList.add("is-in"));
  const video = player.querySelector("video");
  // The click on the button counts as a gesture, so the voice-over may play;
  // a browser that still refuses gets it muted (the controls can unmute).
  video.play().catch(() => {
    video.muted = true;
    video.play().catch(() => {});
  });
  player.querySelector(".ref-video-x").addEventListener("click", closeVideo);
  player.addEventListener("click", (event) => {
    if (event.target === player) closeVideo();
  });
}

$("ref-watch")?.addEventListener("click", openVideo);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeVideo();
});

async function copy(text, done) {
  const button = $("ref-copy");
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const field = $("ref-link");
    field.select();
    document.execCommand("copy");
  }
  const before = button.textContent;
  button.textContent = done.length < 14 ? done : "Copied!";
  const lead = $("ref-lead");
  if (done.length >= 14 && lead) lead.dataset.note = done;
  window.setTimeout(() => {
    button.textContent = before;
  }, 1800);
}

void load();
supabase.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_IN") void load();
});
