import "./template-row.css";
import { api, type TemplateInfo } from "../ipc";
import { icon } from "./icons";

/** The templates are a few tens of KB of pages: asked for once, kept. */
let loaded: Promise<TemplateInfo[]> | null = null;

function templates(): Promise<TemplateInfo[]> {
  loaded ??= api.templateList().catch(() => {
    loaded = null;
    return [];
  });
  return loaded;
}

/** How long each thumbnail waits behind the one before it, so the welcome paints first. */
const STAGGER_MS = 140;

/**
 * The empty chat's "Start with a template" row: a card for each starter site,
 * showing the real page scaled down in a frame nothing can be clicked inside.
 * A click starts a project from that page (onPick); the row waits for it, and
 * comes back to life if it fails.
 */
export function buildTemplateRow(onPick: (id: string) => void | Promise<void>): HTMLElement {
  const row = document.createElement("section");
  row.className = "tpl";
  row.setAttribute("aria-label", "Start with a template");
  row.hidden = true; // no empty heading while the list is on its way

  const head = document.createElement("div");
  head.className = "tpl-head";
  const title = document.createElement("h2");
  title.textContent = "Start with a template";
  const nav = document.createElement("div");
  nav.className = "tpl-nav";
  const prev = navButton("Previous templates", true);
  const next = navButton("More templates", false);
  nav.append(prev, next);
  head.append(title, nav);

  const track = document.createElement("div");
  track.className = "tpl-track";
  row.append(head, track);

  // The arrows go dark at either end.
  const syncNav = () => {
    prev.disabled = track.scrollLeft < 4;
    next.disabled = track.scrollLeft + track.clientWidth >= track.scrollWidth - 4;
  };
  const step = (direction: 1 | -1) => track.scrollBy({ left: direction * track.clientWidth * 0.8, behavior: "smooth" });
  prev.addEventListener("click", () => step(-1));
  next.addEventListener("click", () => step(1));
  track.addEventListener("scroll", syncNav, { passive: true });

  void templates().then((list) => {
    if (list.length === 0 || !row.isConnected) return;
    list.forEach((template, index) => {
      const { card, frame } = buildCard(template);
      card.addEventListener("click", () => {
        if (row.classList.contains("is-busy")) return;
        row.classList.add("is-busy");
        card.classList.add("is-picked");
        void Promise.resolve(onPick(template.id)).finally(() => {
          row.classList.remove("is-busy");
          card.classList.remove("is-picked");
        });
      });
      track.appendChild(card);
      // The page is set a moment later, one card at a time.
      window.setTimeout(() => {
        if (frame.isConnected) frame.srcdoc = template.html;
      }, STAGGER_MS * index);
    });
    row.hidden = false;
    syncNav();
  });
  return row;
}

function navButton(label: string, flip: boolean): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "tpl-arrow";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.appendChild(icon("chevron", 16));
  if (flip) button.classList.add("is-flipped");
  return button;
}

function buildCard(template: TemplateInfo): { card: HTMLButtonElement; frame: HTMLIFrameElement } {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "tpl-card";
  card.title = `${template.name} - ${template.note}. Starts a new project from it.`;
  const shot = document.createElement("span");
  shot.className = "tpl-shot";
  // A sandbox with nothing allowed: no script runs, and the page cannot reach out.
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.title = template.name;
  shot.appendChild(frame);
  const name = document.createElement("span");
  name.className = "tpl-name";
  name.textContent = template.name;
  card.append(shot, name);
  return { card, frame };
}
