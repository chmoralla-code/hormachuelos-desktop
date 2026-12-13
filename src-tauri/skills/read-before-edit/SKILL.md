---
name: read-before-edit
description: Use before changing any existing project or file - read the relevant code first and match the project's own style, structure and libraries, so edits fit in and nothing breaks.
---

# Read before edit

Editing code you have not read is how working projects get broken.

## Before the first edit
- Get the lay of the land: `list_dir` the root, then read `package.json` (or
  `requirements.txt`, `Cargo.toml`, `pubspec.yaml` ...) for the framework,
  scripts and libraries already in use, plus any README or project notes.
- Find the code involved: `grep` for the words on the screen, the route, or
  the component or function name. `read_file` the whole function or
  component, not just the matching line.
- Find who uses it: `grep` for its name, so a change does not break a caller.

## While editing
- Match what is there: the same language, framework, file layout, naming,
  quote style, indentation and comment style. A React project gets a React
  component, not a jQuery snippet.
- Reuse the project's own helpers, components, styles and libraries. Do not
  add a new library for something the project already does.
- Change the smallest area that does the job. Leave unrelated code exactly
  as it was: no drive-by reformatting or renaming.
- Use `edit_file` for changes to existing files. Rewrite a whole file only
  when it is small or truly being replaced, and keep everything you did not
  mean to change.

## After editing
- Re-read the edited part in context once: imports present, names spelled
  the same as where they are defined, brackets closed.
- Then verify (`verify-before-done`).
