// The Chat side's one-line tool row: node --test src/components/chat-tool-row.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { foldsIntoRow, formatDuration, helperLines, pagesRead, plannedSections, rowLabel, stepLabel, stepMark, stepNote, runHosts, runMark, runSummary, stepRuns } from "./chat-tool-row.ts";

test("each Chat tool reads as a plain verb and its target", () => {
  assert.equal(stepLabel("web_search", { query: "peso rate today" }), 'Searching "peso rate today"');
  assert.equal(stepLabel("read_page", { url: "https://www.bsp.gov.ph/rates?x=1" }), "Reading bsp.gov.ph/rates");
  assert.equal(stepLabel("read_document", { path: "C:\\Users\\me\\Desktop\\Q3 report.pdf" }), "Reading Q3 report.pdf");
  assert.equal(stepLabel("read_document", { path: "C:\\Users\\me\\Desktop\\Q3 report.pdf", page: 1 }), "Reading Q3 report.pdf");
  assert.equal(stepLabel("read_document", { path: "C:\\Users\\me\\Desktop\\Q3 report.pdf", page: 4 }), "Reading Q3 report.pdf (page 4)");
  assert.equal(stepLabel("list_folder", { path: "C:\\Users\\me\\Downloads" }), "Looking in Downloads");
  assert.equal(stepLabel("find_files", { name: "invoice" }), 'Finding "invoice"');
  assert.equal(stepLabel("view_image", { path: "/home/me/cat.png" }), "Looking at cat.png");
  assert.equal(stepLabel("watch_video", { path: "/home/me/clip.mp4" }), "Watching clip.mp4");
  assert.equal(stepLabel("generate_image", {}), "Making an image");
  assert.equal(stepLabel("ask_user", {}), "Asking you");
  assert.equal(stepLabel("remember", {}), "Remembering");
});

test("a step without its target, or a tool the row does not know, stays plain", () => {
  assert.equal(stepLabel("web_search", {}), "Searching the web");
  assert.equal(stepLabel("read_page", { url: "https://example.com/" }), "Reading example.com");
  assert.equal(stepLabel("view_image", { paths: ["/a/one.png", "/a/two.png"] }), "Looking at one.png");
  assert.equal(stepLabel("list_folder", {}), "Looking in a folder");
  assert.equal(stepLabel("run_command", { command: "rm -rf /" }), "Working");
});

test("a connector step names the app and what it asked, never the raw tool name", () => {
  assert.equal(stepLabel("mcp__notion__notion-search", { query: "roadmap" }), "Using Notion: search");
  assert.equal(stepLabel("mcp__github__get_file_contents", {}), "Using GitHub: get file contents");
  assert.equal(stepLabel("mcp__atlassian__getJiraIssue", {}), "Using Jira & Confluence: get jira issue");
  // A second copy of a gallery connector, and one added by hand.
  assert.equal(stepLabel("mcp__linear-2__list_issues", {}), "Using Linear: list issues");
  assert.equal(stepLabel("mcp__team-wiki__lookup", {}), "Using Team wiki: lookup");
  assert.equal(stepLabel("mcp__context7", {}), "Working");
});

test("a Research outline reads as how many sections the helpers will read for", () => {
  assert.equal(stepLabel("research_plan", { sections: [{}, {}, {}, {}] }), "Reading for 4 sections");
  assert.equal(stepLabel("research_plan", { sections: [{}] }), "Reading for 1 section");
  assert.equal(stepLabel("research_plan", {}), "Planning the outline");
  assert.equal(stepLabel("research_plan", { sections: [] }), "Planning the outline");
});

test("a step note is the AI's first sentence, at most 80 characters", () => {
  assert.equal(stepNote("I'll check today's rate first. Then compare."), "I'll check today's rate first.");
  assert.equal(stepNote("Let me read **the BSP page**\nand then answer."), "Let me read the BSP page");
  const long = stepNote("a".repeat(120));
  assert.equal(long.length, 80);
  assert.ok(long.endsWith("…"));
  assert.equal(stepNote(""), "");
});

test("the row while working, and once done, tells the time but no step count", () => {
  assert.deepEqual(rowLabel({ live: true, current: "Reading bsp.gov.ph/rates", note: "Checking today's peso rate", ms: 12_000 }),
    { lead: "Reading bsp.gov.ph/rates", note: "Checking today's peso rate", tail: "12s" });
  assert.deepEqual(rowLabel({ live: false, ms: 28_000, end: "done" }), { lead: "Completed in 28s", note: "", tail: "" });
  assert.equal(rowLabel({ live: false, ms: 5_000, end: "done" }).lead, "Completed in 5s");
});

test("a stopped or failed run says so, and a live row always has a lead", () => {
  assert.equal(rowLabel({ live: false, ms: 40_000, end: "stopped" }).lead, "Stopped after 40s");
  assert.equal(rowLabel({ live: false, ms: 12_000, end: "failed" }).lead, "Failed after 12s");
  assert.deepEqual(rowLabel({ live: true, ms: 2_000 }), { lead: "Working", note: "", tail: "2s" });
});

test("only a step that came back fine gets a tick", () => {
  assert.equal(stepMark({ status: "ok" }), "done");
  assert.equal(stepMark({ status: "error" }), "failed");
  assert.equal(stepMark({ status: "running" }), "running");
  // Cut short by Stop (or any run end) while in flight: settled "ok" for the
  // engine, but never a tick on the row.
  assert.equal(stepMark({ status: "ok", stopped: true }), "stopped");
});

test("what folds into the row: steps and step notes, never notices or the answer", () => {
  const text = { kind: "text" };
  const note = { kind: "note" };
  const thinking = { kind: "thinking" };
  const step = { kind: "group", items: [{}] };
  const thought = { kind: "group", items: [] };
  // A note never folds: a retry, a cut reply, the step limit.
  assert.equal(foldsIntoRow([step, note], 1), false);
  assert.equal(foldsIntoRow([note, step], 0), false);
  // The open answer never folds, after steps or not.
  assert.equal(foldsIntoRow([step, text], 1), false);
  assert.equal(foldsIntoRow([text], 0), false);
  // Words the user saw stay after a notice and a thought, before more words or a step.
  assert.equal(foldsIntoRow([text, note, thought, thinking, text], 0), false);
  assert.equal(foldsIntoRow([text, note, step, text], 0), false);
  // A step note folds once the step it led into lands - not while only a thought follows.
  assert.equal(foldsIntoRow([text, step], 0), true);
  assert.equal(foldsIntoRow([text, thought, thinking], 0), false);
  assert.equal(foldsIntoRow([text, { kind: "group", items: [{}] }, thinking], 0), true);
  // The steps and thoughts themselves fold.
  assert.equal(foldsIntoRow([step, text], 0), true);
  assert.equal(foldsIntoRow([text, thought, thinking], 2), true);
});

test("once the reply settles, every step narration stays folded, an answer written before a step does not", () => {
  const step = { kind: "group", items: [{}] };
  const closing = { kind: "text", text: "Noted for later chats." };
  const listAnswer = { kind: "text", text: "Here is what I found:\n- one\n- two" };
  const paragraphs = { kind: "text", text: "Mount Apo is the highest peak.\n\nMost climbs start in Davao." };
  // Live, any words a step follows fold, as the step note.
  assert.equal(foldsIntoRow([listAnswer, step, closing], 0), true);
  // Settled, an answer with a list, paragraphs or a long stretch comes back into view.
  assert.equal(foldsIntoRow([listAnswer, step, closing], 0, true), false);
  assert.equal(foldsIntoRow([paragraphs, step], 0, true), false);
  assert.equal(foldsIntoRow([{ kind: "text", text: `${"word ".repeat(70)}end.` }, step], 0, true), false);
  // A narration of a sentence or two stays in the row, marked up or not.
  assert.equal(foldsIntoRow([{ kind: "text", text: "The path is slightly different - the folder is `boostsocial`. Let me look inside it." }, step, closing], 0, true), true);
  assert.equal(foldsIntoRow([{ kind: "text", text: `${"word ".repeat(20)}end.` }, step], 0, true), true);
  assert.equal(foldsIntoRow([{ kind: "text", text: "Now opening **`notes.txt`**." }, step], 0, true), true);
  // Settling folds nothing that stayed out live.
  assert.equal(foldsIntoRow([closing], 0, true), false);
  assert.equal(foldsIntoRow([step, closing], 1, true), false);
  assert.equal(foldsIntoRow([step, closing], 0, true), true);
});

test("durations keep the largest two units", () => {
  assert.equal(formatDuration(45_000), "45s");
  assert.equal(formatDuration(198_000), "3m 18s");
  assert.equal(formatDuration(3_900_000), "1h 5m");
});

test("steps between two notes become one run, a note ends a run", () => {
  const runs = stepRuns([
    { state: "note", words: "I'll start by listing the folder." },
    { state: "done", tool: "list_folder", words: "Looking in boostsocial" },
    { state: "done", tool: "read_document", words: "Reading README.md" },
    { state: "note", words: "Let me look deeper." },
    { state: "running", tool: "list_folder", words: "Looking in app" }
  ]);
  assert.deepEqual(runs.map((line) => (line.kind === "note" ? "note" : line.steps.length)), ["note", 2, "note", 1]);
  assert.equal(runs[1].steps[1].words, "Reading README.md");
  assert.deepEqual(stepRuns([]), []);
});

test("a Research helper is its own line under the outline, with the pages it has read", () => {
  assert.equal(pagesRead(0), "0 pages read");
  assert.equal(pagesRead(1), "1 page read");
  assert.equal(pagesRead(5), "5 pages read");
  const runs = stepRuns([
    { state: "running", tool: "research_plan", words: "Reading for 2 sections" },
    { state: "running", words: "Yields and harvests", pages: "1 page read" },
    { state: "done", words: "Farmers' income", pages: "4 pages read" }
  ]);
  assert.deepEqual(runs.map((line) => line.kind), ["run", "helper", "helper"]);
  assert.deepEqual(runs[1], { kind: "helper", state: "running", words: "Yields and harvests", pages: "1 page read" });
  assert.equal(runs[2].pages, "4 pages read");
});

test("every planned section has a line from the start; a helper joins its own line when it starts", () => {
  assert.deepEqual(plannedSections({ sections: [{ heading: " Yields " }, { heading: "Floods", brief: "x" }, { brief: "no heading" }, null] }), ["Yields", "Floods"]);
  assert.deepEqual(plannedSections({}), []);
  assert.deepEqual(plannedSections({ sections: "four" }), []);
  const helper = (heading, state, pages) => ({ heading, state, pages });
  // None started: each section waits, in the outline's order.
  assert.deepEqual(helperLines(["A", "B"], [], true), [
    { state: "waiting", words: "A", pages: "waiting" },
    { state: "waiting", words: "B", pages: "waiting" }
  ]);
  // A started helper takes its own line, in place; the rest keep waiting.
  assert.deepEqual(helperLines(["A", "B", "C"], [helper("B", "running", 2), helper("A", "done", 4)], true), [
    { state: "done", words: "A", pages: "4 pages read" },
    { state: "running", words: "B", pages: "2 pages read" },
    { state: "waiting", words: "C", pages: "waiting" }
  ]);
  // Two sections with one heading match their helpers in the order they started.
  assert.deepEqual(helperLines(["A", "A", "B"], [helper("A", "done", 3), helper("A", "running", 1)], true).map((l) => `${l.words}:${l.pages}`), ["A:3 pages read", "A:1 page read", "B:waiting"]);
  // A helper no section names still gets a line, after the planned ones.
  assert.deepEqual(helperLines(["A"], [helper("Z", "running", 0), helper("A", "done", 1)], true).map((l) => `${l.words}:${l.pages}`), ["A:1 page read", "Z:0 pages read"]);
  // Once the run is over a section that never started is not "waiting" any more.
  assert.deepEqual(helperLines(["A", "B"], [helper("A", "done", 5)], false).map((l) => l.words), ["A"]);
  // No outline known: the helpers alone, as before.
  assert.deepEqual(helperLines([], [helper("A", "running", 0)], true).map((l) => l.words), ["A"]);
});

test("a run keeps the sites each web search found, and its line shows them once each", () => {
  const [run] = stepRuns([
    { state: "done", tool: "web_search", words: 'Searching "peso rate"', hosts: ["bsp.gov.ph", "reuters.com"] },
    { state: "done", tool: "read_page", words: "Reading bsp.gov.ph/rates" },
    { state: "done", tool: "web_search", words: 'Searching "usd php"', hosts: ["reuters.com", "xe.com", "wise.com", "ft.com"] }
  ]);
  assert.deepEqual(run.steps.map((step) => step.hosts), [["bsp.gov.ph", "reuters.com"], [], ["reuters.com", "xe.com", "wise.com", "ft.com"]]);
  assert.deepEqual(runHosts(run.steps, 5), ["bsp.gov.ph", "reuters.com", "xe.com", "wise.com", "ft.com"]);
  assert.deepEqual(runHosts(run.steps, 2), ["bsp.gov.ph", "reuters.com"]);
});

test("a run reads as what it did, in the order it first did it", () => {
  assert.equal(runSummary(["list_folder", "read_document", "read_document", "read_document", "read_document"]), "Looked in a folder, read 4 files");
  assert.equal(runSummary(["web_search", "read_page", "web_search"]), "Searched the web 2 times, read a page");
  assert.equal(runSummary(["find_files", "view_image", "view_image"]), "Searched for files, looked at 2 pictures");
  // A tool the row does not know never shows its raw name.
  assert.equal(runSummary(["mystery_tool"]), "Took a step");
  assert.equal(runSummary(["mcp__notion__notion-search", "mcp__notion__notion-fetch", "web_search"]), "Used Notion 2 times, searched the web");
  assert.equal(runSummary(["mcp__monday__get_board"]), "Used monday.com");
  // The Research outline step: planned once, so never "took a step".
  assert.equal(runSummary(["research_plan"]), "Planned the report");
});

test("a run spins while a step runs, and is only ticked when its steps came back", () => {
  assert.equal(runMark(["done", "running"]), "running");
  assert.equal(runMark(["done", "stopped"]), "stopped");
  assert.equal(runMark(["failed", "failed"]), "failed");
  assert.equal(runMark(["done", "failed"]), "done");
  assert.equal(runMark(["done"]), "done");
});
