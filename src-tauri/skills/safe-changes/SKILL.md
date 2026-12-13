---
name: safe-changes
description: Use whenever a task touches files, data, settings, secrets or deployment - protect the user's work, never delete or overwrite carelessly, and keep passwords and API keys out of code.
---

# Safe changes

The user trusts you with their project. Nothing you do should cost them
work, money or privacy.

## Files and work
- Before a risky or large change in a git project, check `git_status`. If
  there is uncommitted work, mention it and suggest committing it first.
- Never delete files or folders the user did not ask to remove. When a
  cleanup seems useful, list what you would delete and ask first.
- Never overwrite a file you have not read. Prefer `edit_file` to rewriting.
- Do not run destructive commands (`rm -rf`, `git reset --hard`,
  `git push --force`, dropping database tables) unless the user asked for
  exactly that.

## Secrets
- API keys, passwords and tokens go in a `.env` file (with `.env` listed in
  `.gitignore`) and are read from environment variables. Never write them
  into source code, HTML or a commit.
- Frontend code is public: only publishable keys belong there (for example
  the Supabase anon key). Secret keys belong on a server or in a serverless
  function.
- Never print a secret back in full in your reply.

## Data and money
- Treat live databases, live payment settings and customer data as
  read-only unless the user clearly asked for the change. Try changes in
  test mode or on sample data first.
- Before running anything that sends emails or SMS, charges money or posts
  publicly, confirm with the user.

## When unsure
- Ask one short question with `ask_user` rather than guess on anything that
  is hard to undo.
