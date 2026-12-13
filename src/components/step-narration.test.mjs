// Step-narration gating rules: node --test src/components/step-narration.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isFillerNote,
  isVerificationTool,
  maxShownNotes,
  mutationSurface,
  noteMayStand,
  repeatsNote
} from "./step-narration.ts";

const baseCtx = {
  shown: 1,
  runMs: 90_000,
  stepsSinceNote: 0,
  elapsedSinceLastMs: 5_000,
  mutatedSurfaces: new Set(),
  verifiedAfterChange: false,
  planCreated: false,
  previous: "I'll check what the migration actually created before rewriting the two functions."
};

test("opening move always stands regardless of length or phrasing", () => {
  assert.equal(noteMayStand("Let me check.", { ...baseCtx, shown: 0 }), true);
  assert.equal(noteMayStand("", { ...baseCtx, shown: 0 }), false);
});

test("video scenario: pinpointed note before live Supabase migration stands both as first external mutation and spaced milestone", () => {
  const note =
    "Both hardcoded 56 spots are now pinpointed — a surgical replace keeps everything else in those two live functions intact.";

  assert.equal(
    mutationSurface("mcp__supabase__apply_migration", { name: "point_topup", query: "CREATE OR REPLACE FUNCTION ..." }),
    "external"
  );
  assert.equal(
    noteMayStand(note, {
      ...baseCtx,
      nextTool: "mcp__supabase__apply_migration",
      nextArgs: { name: "point_topup_and_quote_at_live_fx_rate" }
    }),
    true
  );

  // Even after 12 read queries and 75s without treating the next call as a mutation, milestone spacing lets it stand.
  assert.equal(
    noteMayStand(note, {
      ...baseCtx,
      stepsSinceNote: 12,
      elapsedSinceLastMs: 75_000,
      nextTool: "mcp__supabase__execute_sql",
      nextArgs: { query: "SELECT prosrc FROM pg_proc LIMIT 5;" }
    }),
    true
  );
});

test("SQL connector queries distinguish read-only SELECT/WITH from mutating DDL/DML", () => {
  assert.equal(
    mutationSurface("mcp__supabase__execute_sql", { query: "-- inspect\nSELECT * FROM public.users LIMIT 10;" }),
    null
  );
  assert.equal(
    mutationSurface("mcp__supabase__execute_sql", { query: "WITH cte AS (SELECT 1) SELECT * FROM cte;" }),
    null
  );
  assert.equal(
    mutationSurface("mcp__supabase__execute_sql", { query: "CREATE OR REPLACE FUNCTION public.topup() RETURNS void..." }),
    "external"
  );
  assert.equal(
    mutationSurface("mcp__supabase__execute_sql", { query: "ALTER TABLE public.orders ADD COLUMN note text;" }),
    "external"
  );
  assert.equal(
    mutationSurface("mcp__supabase__execute_sql", {
      query: "WITH target AS (SELECT id FROM items) UPDATE items SET active = false;"
    }),
    "external"
  );
});

test("shell mutations are detected while read-only commands stay null", () => {
  assert.equal(mutationSurface("run_command", { command: "git commit -m 'fix'" }), "shell");
  assert.equal(mutationSurface("run_command", { command: "npm install zod" }), "shell");
  assert.equal(mutationSurface("run_command", { command: "supabase db push" }), "shell");
  assert.equal(mutationSurface("run_command", { command: "rm -rf dist/tmp" }), "shell");

  assert.equal(mutationSurface("run_command", { command: "git status" }), null);
  assert.equal(mutationSurface("run_command", { command: "git diff --stat" }), null);
  assert.equal(mutationSurface("run_command", { command: "rg -n noteMayStand src" }), null);
  assert.equal(mutationSurface("run_command", { command: "ls -la" }), null);
});

test("transitioning to a new mutation surface stands when pivot-spaced; same surface stays tucked without milestone spacing", () => {
  const afterExternal = new Set(["external"]);
  assert.equal(
    noteMayStand("Database functions updated; now updating the client module.", {
      ...baseCtx,
      mutatedSurfaces: afterExternal,
      stepsSinceNote: 2,
      elapsedSinceLastMs: 12_000,
      nextTool: "edit_file"
    }),
    true
  );

  const afterFiles = new Set(["files"]);
  assert.equal(
    noteMayStand("Updating the helper file too.", {
      ...baseCtx,
      mutatedSurfaces: afterFiles,
      stepsSinceNote: 2,
      elapsedSinceLastMs: 12_000,
      nextTool: "edit_file"
    }),
    false
  );
});

test("post-mutation verification pivot stands once after changes and not before", () => {
  assert.equal(isVerificationTool("check_project"), true);
  assert.equal(isVerificationTool("run_command", { command: "npm test" }), true);
  assert.equal(isVerificationTool("run_command", { command: "npx tsc --noEmit" }), true);

  // Before any mutation: verification does not trigger the pivot rule.
  assert.equal(
    noteMayStand("Running the baseline test suite now.", {
      ...baseCtx,
      stepsSinceNote: 2,
      elapsedSinceLastMs: 12_000,
      nextTool: "check_project"
    }),
    false
  );

  // First verification after mutations: stands when non-filler and pivot-spaced.
  assert.equal(
    noteMayStand("Both edits are applied — verifying types and unit tests.", {
      ...baseCtx,
      mutatedSurfaces: new Set(["files"]),
      verifiedAfterChange: false,
      stepsSinceNote: 2,
      elapsedSinceLastMs: 12_000,
      nextTool: "check_project"
    }),
    true
  );

  // Second verification after already verified: stays tucked without full milestone spacing.
  assert.equal(
    noteMayStand("Re-running typecheck after formatting cleanup.", {
      ...baseCtx,
      mutatedSurfaces: new Set(["files"]),
      verifiedAfterChange: true,
      stepsSinceNote: 2,
      elapsedSinceLastMs: 12_000,
      nextTool: "run_command",
      nextArgs: { command: "tsc --noEmit" }
    }),
    false
  );
});

test("initial plan creation stands when pivot-spaced and non-filler; subsequent updates do not", () => {
  assert.equal(
    noteMayStand("Mapped out a four-step migration plan before modifying the live rate logic.", {
      ...baseCtx,
      planCreated: false,
      stepsSinceNote: 2,
      elapsedSinceLastMs: 12_000,
      nextTool: "update_plan"
    }),
    true
  );

  assert.equal(
    noteMayStand("Marking step one complete in the checklist.", {
      ...baseCtx,
      planCreated: true,
      stepsSinceNote: 2,
      elapsedSinceLastMs: 12_000,
      nextTool: "update_plan"
    }),
    false
  );
});

test("anti-filler deny-list drops short routine chatter while preserving substantive English and Taglish notes", () => {
  assert.equal(isFillerNote("Let me read it."), true);
  assert.equal(isFillerNote("Next, checking the config."), true);
  assert.equal(isFillerNote("Tignan ko muna yung config."), true);

  assert.equal(
    isFillerNote(
      "Checking the existing HORMACHUELOS-CLI tests (mini.test.ts and import-boundaries.test.ts) before finalizing the single-instance plan."
    ),
    false
  );
  assert.equal(isFillerNote("I'll check the logs too since the migration failed."), false);
  assert.equal(
    isFillerNote("Nakita ko na yung bug sa topup function — hardcoded pa rin yung 56 rate."),
    false
  );

  assert.equal(
    noteMayStand("Nakita ko na yung bug sa topup function — hardcoded pa rin yung 56 rate.", {
      ...baseCtx,
      stepsSinceNote: 6,
      elapsedSinceLastMs: 35_000,
      nextTool: "read_file"
    }),
    true
  );
});

test("slow single-step long gap (>= 60s) lets a non-filler milestone stand", () => {
  assert.equal(
    noteMayStand("Production build surfaced two missing exports in the gateway worker.", {
      ...baseCtx,
      stepsSinceNote: 1,
      elapsedSinceLastMs: 65_000,
      nextTool: "read_file"
    }),
    true
  );
});

test("repeatsNote ignores common starter stop-words while still catching repetitive short stubs and overlaps", () => {
  assert.equal(
    repeatsNote(
      "I'll update the database quote function next.",
      "I'll check what the migration actually created first."
    ),
    false
  );
  assert.equal(
    repeatsNote(
      "Both hardcoded 56 spots are now pinpointed.",
      "Both webhook handlers need new validation tests."
    ),
    false
  );
  assert.equal(
    repeatsNote(
      "Ang API route ay kulang sa timeout handling.",
      "Ang UI component ay tapos nang i-update."
    ),
    false
  );

  assert.equal(repeatsNote("Checking the tests again", "Checking the build"), true);
  assert.equal(repeatsNote("Found the bug in auth", "Found the culprit in routing"), true);
  assert.equal(
    repeatsNote(
      "Token refresh fails because expiry is parsed in milliseconds rather than seconds.",
      "Found the root cause: token refresh fails since expiry is read in seconds."
    ),
    true
  );
});

test("streaming guard holds short partial lines until enough text arrives or tool settles them", () => {
  const ctx = {
    ...baseCtx,
    stepsSinceNote: 6,
    elapsedSinceLastMs: 35_000,
    streaming: true
  };
  assert.equal(noteMayStand("Both hardcoded 56 spots", ctx), false);
  assert.equal(
    noteMayStand("Both hardcoded 56 spots are now pinpointed in those functions.", ctx),
    true
  );
  assert.equal(noteMayStand("- First point", ctx), true);
});

test("maxShownNotes scales by elapsed run duration", () => {
  assert.equal(maxShownNotes(30_000), 2);
  assert.equal(maxShownNotes(90_000), 3);
  assert.equal(maxShownNotes(240_000), 4);
  assert.equal(maxShownNotes(600_000), 5);
});
