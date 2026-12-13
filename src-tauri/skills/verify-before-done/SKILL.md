---
name: verify-before-done
description: Use on every task that writes or changes code, before saying it is finished - prove it works (compile check, run it, open it in the browser) instead of assuming it does.
---

# Verify before done

"Done" means you watched it work, not that you wrote it.

## After every change
1. **Compile/type check** - call `check_project`. Fix every error it lists
   before anything else. Never leave a broken file behind.
2. **Run it** - start the thing the user will use:
   - a website or web app: start the dev server with `run_command`, then
     `browser_open` the page and `browser_screenshot` it. Look at the
     screenshot: is the change really on screen, laid out right, with no
     error overlay?
   - a script or backend: run it with a realistic input and read the output.
   - tests exist: run them (`npm test`, `pytest`, `cargo test` ...).
3. **Try the exact thing the user asked for** - click the button, submit the
   form, and for a site, check a narrow (phone) width too.
4. **Read the console/terminal** - `command_output` for the dev server. A
   warning or a stack trace there is a bug, even if the page looks fine.

## If it fails
- Fix it and verify again. Never report success with a known failure.
- After two failed fixes of the same problem, switch to the
  `debug-systematically` skill.

## When you report
- Say what you checked and what you saw ("type check clean, page loads,
  the form saves and the new row shows in the list").
- If something could not be checked (no browser, needs the user's login,
  a paid API), say so plainly and give the user the one step to try.
- Never write "should work" or "this will fix it" about something you did
  not run.
