---
name: fix-errors-from-screenshot
description: Use when the user sends a screenshot or pasted text of an error, a broken page or a strange result - read it, find the cause in their project and fix it, explaining simply.
---

# Fix errors from a screenshot

## Read the screenshot carefully
- Copy out the exact error text, the file name and line number, the URL,
  the program it came from (browser console, terminal, VS Code, phone app,
  hosting dashboard) and anything highlighted in red.
- Note what the user expected versus what they see.
- If the important part is cut off or blurry, ask for the full text or a
  wider screenshot with `ask_user` - one question.

## Find it in the project
- `grep` for the error message, the file, the function or the text visible
  on the page. `read_file` the code around the line it points to.
- Reproduce it yourself when you can: run the same command, open the same
  page (`browser_open`, then check `command_output` / the console).

## Fix
- Follow `debug-systematically`: name the cause in one sentence, then make
  the smallest fix.
- Common causes behind screenshots: missing package (`npm install`), missing
  `.env` value, wrong file path or letter case, server not running, port
  already used, expired login/token, CORS, a typo in a variable name.

## Explain simply
- Tell the user, in plain words and in their language (Taglish is fine if
  they wrote Taglish): what was wrong, what you changed, and how to check
  it is fixed.
- If they must do something themselves (paste a key, click a setting on a
  dashboard), give numbered steps that match what they see on screen.
