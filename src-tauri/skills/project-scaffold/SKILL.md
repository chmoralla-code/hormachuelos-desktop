---
name: project-scaffold
description: Start any software project so it runs on the first try — structure, pinned deps, env handling, error boundaries, README, launch verification. Use for scripts, bots, CLIs, APIs, or projects no domain skill covers.
---

# Project Scaffold

The difference between a project and a pile of files is that a project runs. Every scaffold has one job: someone who has never seen it can install and launch it in under five minutes without guessing. Build toward that bar, then verify it.

## Before writing: answer these four in your head

1. **What runs it?** Pick the runtime the request implies: `node`/`vite` for JS-TS, `python` for scripts/ML/CLIs, `cargo` for Rust CLIs. One runtime — never two unless one is genuinely needed.
2. **How does it start?** There must be exactly one obvious entry point and one obvious command. `npm run dev`, `python main.py`, `cargo run` — pick the convention the ecosystem already uses.
3. **What does it need to know?** Secrets and config go in `.env` (never hardcoded), with `.env.example` committed so the names are discoverable.
4. **What does done look like?** Decide the smallest demonstrable success ("prints X", "serves a page at :3000", "writes output.json") and build to that first.

## The shape

```
my-project/
├─ README.md          # what it is + how to run it — first, not last
├─ .gitignore
├─ .env.example       # every var the code reads, with a safe dummy value
├─ <manifest>         # package.json / pyproject.toml / Cargo.toml
└─ src/ (or main.py)  # smallest layout that fits — don't invent enterprise folders
```

- **Layout matches size.** A script is `main.py` + `requirements.txt`, not a package tree. A web app is `src/` + `index.html`, not 12 top-level folders. Empty folders and placeholder files are clutter, not structure.
- **`.gitignore` covers the runtime's noise**: `node_modules/`, `dist/`, `.env`, `__pycache__/`, `*.pyc`, `target/`, `.venv/`, OS droppings (`Thumbs.db`, `.DS_Store`).
- **Pin dependencies.** `package.json`: exact versions or `~` (never `*`/`latest`). Python: `requirements.txt` with `==` pins or a `pyproject.toml`. A scaffold that installs a different dependency tree every month is a bug waiting.
- **One config layer.** Values the user changes → `.env` + a config module that reads them once. Values the developer changes → constants at the top of the file they belong to. Never `.env` for things that are really constants, never constants for secrets.

## Every project gets these five

1. **README.md** — in this order: what it does (one sentence), prerequisites (runtime + version), install command, run command, where output lands. No marketing prose, no TODO sections.
2. **`.env.example`** — every env var the code touches, commented with where to get the real value. Code that reads `process.env.X` with no example is a scavenger hunt.
3. **A start script that works** — `npm run dev`/`python main.py`/`cargo run` must do the thing, not print "edit me first". If the first run needs a key, fail with a sentence: `Missing OPENAI_API_KEY — copy .env.example to .env and fill it in.` Never a raw stack trace for a missing env var.
4. **An error boundary at the right level** — top-level `try/catch` (or `main()` wrapper) that converts expected failures (missing file, bad flag, no network) into one readable line each. Not per-line try/catch — one net at the edge.
5. **A `.gitignore`** — from step one, not as an afterthought.

## Verify like a new user

Before declaring the scaffold done, run the actual onboarding path:

1. Fresh shell, `cd` into the project.
2. Run the install command — it must exit 0.
3. Run the start command — it must produce the demo output, not an error.
4. Break one thing on purpose (rename the `.env`, pass a bad flag) — the failure must read like a sentence, not a traceback.
5. Check `README` commands against reality — every command in it has been run.

If any step fails, fix the scaffold — not the instructions — unless the instruction itself was wrong.

## Diagnosis

| Symptom | Cause | Fix |
|---|---|---|
| `cannot find module` on first run | Missing dependency or wrong install step | Add to manifest, re-run install |
| Works on your machine only | Unpinned deps, absolute paths, OS-specific command | Pin versions, use relative paths, document prerequisites |
| Crashes with a traceback on missing config | No error boundary | Top-level catch → one readable line |
| User asks "how do I run this" | README missing or wrong | Write the 4-section README, run its commands yourself |
| `.env` committed | Missing `.gitignore` entry | Add it, `git rm --cached .env`, rotate any real secret |
| Two ways to start it, one broken | Ambiguous entry | Keep the one that works, delete the other |
