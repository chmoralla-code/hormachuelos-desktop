// The account page's Tasks tab: things a client can do to bring in more
// clients, each paying once (my_tasks() / claim_task() in the database).
// Counted tasks (friends who bought a plan) are claimed with one click once
// done; link tasks take a link to the post, which the dashboard approves;
// screenshot tasks send pictures to the edge function task-verify, and an AI
// check opens their Claim button. A task's reward_label, when it has one, is
// shown in place of a peso amount.

import { supabase } from "./auth.js?v=7";

const SITE = "https://hormachuelos.com";

const $ = (id) => document.getElementById(id);

function peso(amount) {
  return `₱${Number(amount || 0).toLocaleString("en-PH")}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

let inviteLink = "";

async function load() {
  const list = $("task-list");
  if (!list) return;
  const { data: session } = await supabase.auth.getSession();
  if (!session?.session) return;
  const { data, error } = await supabase.rpc("my_tasks");
  if (error || !Array.isArray(data?.tasks)) {
    list.replaceChildren(el("li", "task-empty", "Could not load your tasks - refresh to try again."));
    return;
  }
  render(data);
}

function render(data) {
  inviteLink = data.code ? `${SITE}/r/${data.code}` : "";
  const copy = $("task-copy");
  if (copy) copy.disabled = !inviteLink;
  $("task-credit").textContent = peso(data.credit_php);
  $("task-list").replaceChildren(...data.tasks.map(taskRow));
  $("task-rules").textContent =
    `AI credit only pays for AI model plans: it comes off your next QR Ph payment automatically, ` +
    `lasts ${data.credit_days ?? 90} days and can't be cashed out. Each task pays once.`;
}

/** One task: what to do and its reward, then its progress or what to send. */
function taskRow(task) {
  if (task.kind === "screenshot") return shotRow(task);
  const counted = task.kind === "paid_friends";
  const done = task.status === "rewarded";
  const waiting = task.status === "pending";
  const ready = counted && !done && task.progress >= task.goal;
  const row = el("li", "task");
  row.dataset.state = done ? "done" : waiting ? "pending" : ready ? "ready" : "todo";

  const main = el("div", "task-main");
  main.append(el("div", "task-title", task.title), el("p", "task-detail", task.detail));
  if (counted && !done) {
    const bar = el("div", "task-progress");
    const fill = el("span");
    fill.style.width = `${Math.round((Math.min(task.progress, task.goal) / task.goal) * 100)}%`;
    bar.append(fill);
    const count = el("span", "task-count", `${task.progress} / ${task.goal}`);
    const line = el("div", "task-progress-row");
    line.append(bar, count);
    main.append(line);
  }
  const note = el("p", "task-note");
  note.setAttribute("role", "status");
  if (done) note.textContent = `${peso(task.reward_php)} added to your AI credit.`;
  else if (waiting) note.textContent = "Link sent - we'll check it soon.";
  else if (task.status === "rejected")
    note.textContent = `Not approved${task.note ? `: ${task.note}` : ""}. You can send another link.`;
  if (!counted && !done && !waiting) main.append(proofForm(task, note));
  main.append(note);

  const side = el("div", "task-side");
  side.append(el("span", "task-reward", peso(task.reward_php)));
  if (done) side.append(el("span", "task-badge", "Done"));
  else if (waiting) side.append(el("span", "task-badge", "In review"));
  else if (counted) {
    const claim = el("button", "ref-copy task-claim", "Claim");
    claim.type = "button";
    claim.disabled = !ready;
    claim.addEventListener("click", () => void send(task.id, null, claim, note));
    side.append(claim);
  }
  row.append(main, side);
  return row;
}

/** A task proven with screenshots: its links, the pictures, then Claim once they pass. */
function shotRow(task) {
  const done = task.status === "rewarded";
  const passed = task.status === "verified";
  const row = el("li", "task");
  row.dataset.state = done ? "done" : passed ? "ready" : "todo";

  const main = el("div", "task-main");
  main.append(el("div", "task-title", task.title), el("p", "task-detail", task.detail));
  if (!done && Array.isArray(task.links) && task.links.length) {
    const links = el("div", "task-links");
    for (const link of task.links) {
      const a = el("a", "task-link", link.label);
      a.href = link.url;
      a.target = "_blank";
      a.rel = "noopener";
      links.append(a);
    }
    main.append(links);
  }
  const note = el("p", "task-note");
  note.setAttribute("role", "status");
  if (done) note.textContent = task.reward === "free_hours"
    ? `${task.reward_label} added to your free time.`
    : "Claimed - enjoy your reward!";
  else if (passed) note.textContent = "Your screenshots passed the check - press Claim.";
  else if (task.status === "rejected")
    note.textContent = `Not approved${task.note ? `: ${task.note.replace(/\.?$/, ".")}` : "."} You can send new screenshots.`;
  if (!done && !passed) main.append(shotForm(task, note));
  main.append(note);

  const side = el("div", "task-side");
  side.append(el("span", "task-reward", task.reward_label || peso(task.reward_php)));
  if (done) side.append(el("span", "task-badge", "Done"));
  else {
    const claim = el("button", "ref-copy task-claim", "Claim");
    claim.type = "button";
    claim.disabled = !passed;
    claim.addEventListener("click", () => void send(task.id, null, claim, note));
    side.append(claim);
  }
  row.append(main, side);
  return row;
}

/** A screenshot made small enough to send: at most 1600 px on its long side, as JPEG. */
async function shrink(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.85);
}

/** The pictures for a screenshot task, sent to the AI check. */
function shotForm(task, note) {
  const most = task.shots || 3;
  const form = el("form", "task-proof task-shots");
  const input = el("input", "task-file");
  input.type = "file";
  input.accept = "image/png,image/jpeg,image/webp";
  input.multiple = most > 1;
  input.required = true;
  input.setAttribute("aria-label", `Screenshots for: ${task.title}`);
  const submit = el("button", "ref-copy", "Send screenshots");
  submit.type = "submit";
  form.append(input, submit);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const files = [...input.files];
    if (!files.length) return;
    if (files.length > most) {
      note.textContent = `Pick at most ${most} screenshots.`;
      return;
    }
    submit.disabled = true;
    input.disabled = true;
    note.textContent = "Checking your screenshots - this can take up to a minute…";
    try {
      const images = await Promise.all(files.map(shrink));
      const { data, error } = await supabase.functions.invoke("task-verify", { body: { task: task.id, images } });
      if (error) {
        let message = "The check did not go through - try again.";
        try {
          const body = await error.context.json();
          if (body?.error) message = body.error;
        } catch {
          // no readable body
        }
        throw new Error(message);
      }
      if (!data?.ok) throw new Error("The check did not go through - try again.");
      await load();
    } catch (err) {
      note.textContent = err instanceof Error && err.message ? err.message : "That picture could not be read - try a PNG or JPEG.";
      submit.disabled = false;
      input.disabled = false;
    }
  });
  return form;
}

/** The link to the post, for a task the dashboard checks by hand. */
function proofForm(task, note) {
  const form = el("form", "task-proof");
  const input = el("input", "ref-link");
  input.type = "url";
  input.required = true;
  input.placeholder = "https://… link to your post";
  input.setAttribute("aria-label", `Link for: ${task.title}`);
  const submit = el("button", "ref-copy", "Send");
  submit.type = "submit";
  form.append(input, submit);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void send(task.id, input.value, submit, note);
  });
  return form;
}

async function send(id, proof, button, note) {
  button.disabled = true;
  const { data, error } = await supabase.rpc("claim_task", { p_task: id, p_proof: proof });
  if (error) {
    note.textContent = error.message;
    button.disabled = false;
    return;
  }
  render(data);
}

$("task-copy")?.addEventListener("click", async () => {
  if (!inviteLink) return;
  const button = $("task-copy");
  try {
    await navigator.clipboard.writeText(inviteLink);
  } catch {
    window.prompt("Copy your invite link:", inviteLink);
  }
  const before = button.textContent;
  button.textContent = "Link copied!";
  window.setTimeout(() => {
    button.textContent = before;
  }, 1800);
});

void load();
supabase.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_IN") void load();
});
