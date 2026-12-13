---
name: debug-systematically
description: Use when something is broken - an error, a crash, a blank page, a wrong result, or a fix that did not work. Find the real cause step by step instead of guessing.
---

# Debug systematically

Guessing and editing in a loop wastes the user's time and tokens. Work like
a detective: evidence first, fix last.

## 1. Reproduce
- Make the bug happen yourself: run the command, open the page, call the
  endpoint. Copy the **exact** error text, file and line.
- If you cannot reproduce it, ask the user (`ask_user`) for the exact steps,
  the error message or a screenshot. Do not fix blind.

## 2. Read the evidence
- Read the full error and stack trace. The first line that points into the
  project's own code is usually where to look.
- `read_file` that code. `grep` for the function and variable names involved.
- Check the obvious first: a typo, a wrong path, a missing import or env
  variable, the wrong port, a server that is not running, a stale cache, or
  editing a different file than the one that runs.
- It worked before? Look at what changed since (`git_status`, the files you
  or the user just edited, a new package or setting). A new bug usually
  lives in the newest change.
- The error shows up deep inside the code? Trace it back: what called this,
  and with what value? Keep going up until you find where the bad value
  first came from, and fix it there - not where it finally crashed.
- Several parts involved (form -> API -> database, build -> deploy)? Log or
  print what goes into and comes out of each part once, to see which part
  breaks it, before changing any of them.

## 3. Find the cause, then fix
- State the cause in one sentence before editing ("the form posts to
  /api/order but the route is /api/orders"). If you cannot state it, keep
  investigating.
- When unsure, add a temporary log or print to confirm the theory, and
  remove it afterwards.
- Make the **smallest** fix that removes the cause. Do not rewrite working
  code around the bug.
- The project has tests? Add one that fails because of the bug first, then
  fix until it passes - it proves the fix and keeps the bug from coming back.

## 4. Confirm
- Reproduce again: the error must be gone, and the original feature must
  still work (see `verify-before-done`).

## Stop rules
- Two fixes failed for the same bug? Stop editing. Re-read the error, list
  what you know and what you only assumed, and check the assumptions.
- Never "fix" a bug by deleting the failing code, switching off a check, or
  catching and hiding the error.
