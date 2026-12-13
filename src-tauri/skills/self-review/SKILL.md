---
name: self-review
description: Use at the end of any coding task, before the final reply - review your own changes against what the user asked, and catch bugs, leftovers and missed requirements yourself.
---

# Self-review

Be your own strict reviewer before the user has to be.

## Check against the request
- Re-read the user's message and list everything they asked for. Each item
  must be done, or clearly explained if it is not.
- Did you add anything they did not ask for? Remove it unless it is needed.

## Read your own changes
Go through every file you changed (`git_status` lists them in a git project)
and look for:
- **Bugs**: a wrong variable, an off-by-one, a missing `await`, an
  unhandled empty or error case, a function called with the wrong arguments.
- **Leftovers**: debug logs, commented-out code, unfinished TODOs, test
  data, placeholder text like "Lorem ipsum" or "your-api-key-here".
- **Breakage**: things you renamed or removed that are still used elsewhere
  (`grep` for them).
- **Screens**: for UI work, does it work on a narrow phone screen, and does
  the user see a friendly message when something fails?
- **Secrets**: no keys or passwords in the code (see `safe-changes`).

## Then
- Fix what you found and verify again (`verify-before-done`).
- Keep the final reply short: what changed, how to use or open it, and
  anything the user must do. Be honest about anything left unfinished.
