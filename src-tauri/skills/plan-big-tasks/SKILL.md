---
name: plan-big-tasks
description: Use when a request is big or has many parts - a whole website, app, feature set, migration or redesign. Write a short plan first, then build it step by step and keep track.
---

# Plan big tasks

Big jobs fail when the work wanders. A plan keeps every step on target.

## Before building
1. Restate the goal in one or two sentences, in the user's own terms.
2. If something essential is unknown (the framework, the payment method,
   brand colors, where it will be hosted), ask in **one** `ask_user`
   message with options, not a series of questions. Pick sensible defaults
   for everything else and say which ones you picked.
3. Look at what already exists (`list_dir`, `glob`, the key files), so the
   plan fits the project instead of fighting it.
4. Write the plan for the user: 3-8 numbered steps, each one a visible result
   ("Product page shows items from the database"), not a vague activity.

## While building
- Do one step at a time. Finish it, verify it (`verify-before-done`), then
  move on. Say briefly which step you are on.
- Keep the plan honest: when a step turns out different, update the plan and
  say why.
- Do not start a new step while an earlier one is still broken.
- Stay in scope: no extra features the user did not ask for. Mention good
  ideas at the end instead.

## At the end
- Go back through the plan: is every step done and checked?
- Summarize what was built, how to run or open it, and anything the user
  still has to do (keys to add, a deploy to click).
