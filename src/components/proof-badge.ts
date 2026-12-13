/**
 * The proof badge under a finished reply: "Verified", "Check failed" or "Not
 * checked", from the checks the app ran on the work by itself before the run
 * could call itself done (agent.rs `Proof`) - never from what the model says.
 * It stays visible, unlike the hover-only action row, and a click opens the
 * list of what was checked.
 */
import "./proof-badge.css";
import type { RunProof } from "../ipc";
import { icon } from "./icons";

const WORDS: Record<RunProof["verdict"], { glyph: string; label: string; title: string }> = {
  verified: {
    glyph: "shieldCheck",
    label: "Verified",
    title: "The app checked this work itself, and every check passed"
  },
  failed: {
    glyph: "x",
    label: "Check failed",
    title: "The app checked this work itself, and a check still fails"
  },
  unchecked: {
    glyph: "shield",
    label: "Not checked",
    title: "This run changed files, but nothing the app can check applied - try it before relying on it"
  }
};

/** A run that built something (not a film itself) can be turned into its ad. */
export function canMakeAd(proof: RunProof): boolean {
  return !proof.checks.some((check) => /\bfilm\b/i.test(check.label));
}

export function proofBadge(proof: RunProof, onMakeAd?: () => void): HTMLElement {
  const words = WORDS[proof.verdict] ?? WORDS.unchecked;
  const box = document.createElement("div");
  box.className = `proof proof-${proof.verdict}`;

  const badge = document.createElement("button");
  badge.type = "button";
  badge.className = "proof-badge";
  badge.title = words.title;
  const label = document.createElement("span");
  const count = proof.checks.length;
  label.textContent = count ? `${words.label} · ${count} ${count === 1 ? "check" : "checks"}` : words.label;
  badge.append(icon(words.glyph, 13), label);
  box.appendChild(badge);

  // "Make an ad": the work this chat built, turned into a promo video request.
  if (onMakeAd && canMakeAd(proof)) {
    const ad = document.createElement("button");
    ad.type = "button";
    ad.className = "proof-ad";
    ad.title = "Make a short promo video of what this chat built - the request lands in the message box to edit first";
    const adLabel = document.createElement("span");
    adLabel.textContent = "Make an ad";
    ad.append(icon("film", 13), adLabel);
    ad.addEventListener("click", onMakeAd);
    box.appendChild(ad);
  }

  const list = document.createElement("ul");
  list.className = "proof-list";
  list.hidden = true;
  if (count) {
    for (const check of proof.checks) {
      const row = document.createElement("li");
      row.className = check.passed ? "proof-pass" : "proof-fail";
      const text = document.createElement("span");
      text.textContent = check.label;
      row.append(icon(check.passed ? "check" : "x", 12), text);
      list.appendChild(row);
    }
  } else {
    const row = document.createElement("li");
    row.className = "proof-none";
    row.textContent = "No build, test, page or film check applied to these changes.";
    list.appendChild(row);
  }
  box.appendChild(list);

  badge.setAttribute("aria-expanded", "false");
  badge.addEventListener("click", () => {
    list.hidden = !list.hidden;
    badge.setAttribute("aria-expanded", String(!list.hidden));
  });
  return box;
}
