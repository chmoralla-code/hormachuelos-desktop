// Pure helper checks for the right panel launcher & workspace: node --test src/components/workspace-helpers.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildSideChatHistory,
  canRunLauncherShortcut,
  defaultPanelVisibility,
  filterConsoleEntries,
  filterWorkspaceTree,
  formatConsoleText,
  isPreviewPanelAllowedOpen,
  pickProjectPreviewTab,
  reducePanelVisibility
} from "./workspace-helpers.ts";

const sampleTree = {
  name: "repo",
  path: "",
  kind: "dir",
  children: [
    {
      name: "src",
      path: "src",
      kind: "dir",
      children: [
        { name: "main.ts", path: "src/main.ts", kind: "file", children: null },
        {
          name: "components",
          path: "src/components",
          kind: "dir",
          children: [
            { name: "workspace.ts", path: "src/components/workspace.ts", kind: "file", children: null },
            { name: "chat.ts", path: "src/components/chat.ts", kind: "file", children: null }
          ]
        }
      ]
    },
    { name: "package.json", path: "package.json", kind: "file", children: null }
  ]
};

test("filterWorkspaceTree returns original tree when query is empty or whitespace", () => {
  assert.equal(filterWorkspaceTree(sampleTree, ""), sampleTree);
  assert.equal(filterWorkspaceTree(sampleTree, "   "), sampleTree);
});

test("filterWorkspaceTree narrows nested files case-insensitively and prunes unmatched dirs", () => {
  const filtered = filterWorkspaceTree(sampleTree, "WORKSP");
  assert.deepEqual(filtered, {
    name: "repo",
    path: "",
    kind: "dir",
    children: [
      {
        name: "src",
        path: "src",
        kind: "dir",
        children: [
          {
            name: "components",
            path: "src/components",
            kind: "dir",
            children: [
              { name: "workspace.ts", path: "src/components/workspace.ts", kind: "file", children: null }
            ]
          }
        ]
      }
    ]
  });
});

test("filterWorkspaceTree keeps all children when a non-root directory matches", () => {
  const filtered = filterWorkspaceTree(sampleTree, "components");
  assert.equal(filtered?.children?.length, 1);
  assert.equal(filtered?.children?.[0]?.children?.[0]?.children?.length, 2);
});

test("filterWorkspaceTree matches relative paths and returns null when nothing matches", () => {
  const byPath = filterWorkspaceTree(sampleTree, "src/main");
  assert.equal(byPath?.children?.[0]?.children?.[0]?.name, "main.ts");
  assert.equal(filterWorkspaceTree(sampleTree, "does-not-exist"), null);
});

test("filterConsoleEntries and formatConsoleText handle streams cleanly", () => {
  const entries = [
    { stream: "stdout", line: "Server started" },
    { stream: "stderr", line: "Warning: port busy" },
    { stream: "STDERR", line: "Fatal error" }
  ];
  assert.deepEqual(filterConsoleEntries(entries, "all"), entries);
  assert.deepEqual(filterConsoleEntries(entries, "stderr"), [
    { stream: "stderr", line: "Warning: port busy" },
    { stream: "STDERR", line: "Fatal error" }
  ]);
  assert.equal(
    formatConsoleText(filterConsoleEntries(entries, "stderr")),
    "[stderr] Warning: port busy\n[STDERR] Fatal error"
  );
});

test("pickProjectPreviewTab prefers existing project page over blank tab and avoids external websites", () => {
  const isServedHere = (url, origin) => Boolean(origin) && url.startsWith(origin);
  const origin = "http://127.0.0.1:4321";

  const withExternalOnly = [
    { id: "ext", pagePath: "", native: true, historyLength: 1, url: "https://github.com", urlInput: "https://github.com" }
  ];
  assert.equal(pickProjectPreviewTab(withExternalOnly, origin, isServedHere), null);

  const withBlankAndExternal = [
    { id: "blank", pagePath: "", native: false, historyLength: 0, url: "", urlInput: "" },
    { id: "ext", pagePath: "", native: true, historyLength: 1, url: "https://github.com", urlInput: "https://github.com" }
  ];
  assert.equal(pickProjectPreviewTab(withBlankAndExternal, origin, isServedHere), "blank");

  const withSceneAndProject = [
    { id: "proj1", pagePath: "index.html", native: true, historyLength: 1, url: `${origin}/index.html`, urlInput: "" },
    { id: "scene1", scene: "video/run-1/scene.html", pagePath: "", native: true, historyLength: 1, url: `${origin}/__scene-player`, urlInput: "" },
    { id: "blank", pagePath: "", native: false, historyLength: 0, url: "", urlInput: "" }
  ];
  assert.equal(pickProjectPreviewTab(withSceneAndProject, origin, isServedHere), "proj1");

  const servedNoPagePath = [
    { id: "proj2", pagePath: "", native: true, historyLength: 1, url: `${origin}/about.html`, urlInput: `${origin}/about.html` }
  ];
  assert.equal(pickProjectPreviewTab(servedNoPagePath, origin, isServedHere), "proj2");
});

test("canRunLauncherShortcut requires open unobstructed launcher without modifiers, inputs, or terminal focus", () => {
  const base = {
    opened: true,
    launcherHidden: false,
    addMenuOpen: false,
    obscured: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    inEditable: false,
    inTerminal: false
  };
  assert.equal(canRunLauncherShortcut(base), true);
  for (const key of [
    "addMenuOpen",
    "obscured",
    "altKey",
    "ctrlKey",
    "metaKey",
    "shiftKey",
    "repeat",
    "isComposing",
    "inEditable",
    "inTerminal",
    "launcherHidden"
  ]) {
    assert.equal(canRunLauncherShortcut({ ...base, [key]: true }), false, `expected false when ${key}=true`);
  }
  assert.equal(canRunLauncherShortcut({ ...base, opened: false }), false);
});

test("buildSideChatHistory preserves context, skips empty assistant placeholders, and avoids duplicating the new prompt", () => {
  assert.deepEqual(buildSideChatHistory(undefined, []), []);

  const context = [{ role: "user", content: "main question", tool_call_id: null, tool_name: null, tool_calls: null }];
  const prior = [
    { role: "user", text: "first side question" },
    { role: "assistant", text: "   " },
    { role: "assistant", text: "first side answer" }
  ];
  assert.deepEqual(buildSideChatHistory(context, prior), [
    ...context,
    { role: "user", content: "first side question", tool_call_id: null, tool_name: null, tool_calls: null },
    { role: "assistant", content: "first side answer", tool_call_id: null, tool_name: null, tool_calls: null }
  ]);
});

test("panel visibility defaults open on Code, hides on Chat, and respects explicit user close", () => {
  // Default launch on Code side is open.
  const initial = defaultPanelVisibility();
  assert.deepEqual(initial, { userWantsOpen: true, sideHidden: false });
  assert.equal(isPreviewPanelAllowedOpen(initial), true);

  // Launch on Chat side stays hidden, then switching to Code opens by default.
  const launchedOnChat = reducePanelVisibility(initial, "hide_for_side");
  assert.equal(isPreviewPanelAllowedOpen(launchedOnChat), false);
  const switchedToCode = reducePanelVisibility(launchedOnChat, "show_for_side");
  assert.equal(isPreviewPanelAllowedOpen(switchedToCode), true);

  // Code -> Chat -> Code round-trip preserves open state.
  const backToChat = reducePanelVisibility(switchedToCode, "hide_for_side");
  assert.equal(isPreviewPanelAllowedOpen(backToChat), false);
  const backToCode = reducePanelVisibility(backToChat, "show_for_side");
  assert.equal(isPreviewPanelAllowedOpen(backToCode), true);

  // Explicit close persists across Code -> Chat -> Code transitions until reopened.
  const userClosed = reducePanelVisibility(backToCode, "close");
  assert.equal(isPreviewPanelAllowedOpen(userClosed), false);
  const chatWhileClosed = reducePanelVisibility(userClosed, "hide_for_side");
  assert.equal(isPreviewPanelAllowedOpen(chatWhileClosed), false);
  const codeStillClosed = reducePanelVisibility(chatWhileClosed, "show_for_side");
  assert.equal(isPreviewPanelAllowedOpen(codeStillClosed), false);

  // Calling open while hidden on Chat remembers intent without popping open on Chat.
  const hiddenWithOpenIntent = reducePanelVisibility(chatWhileClosed, "open");
  assert.equal(isPreviewPanelAllowedOpen(hiddenWithOpenIntent), false);
  const revealedOnCode = reducePanelVisibility(hiddenWithOpenIntent, "show_for_side");
  assert.equal(isPreviewPanelAllowedOpen(revealedOnCode), true);
});
