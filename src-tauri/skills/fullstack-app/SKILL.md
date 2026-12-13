---
name: fullstack-app
description: Build a complete working product end to end - scaffold, backend, UI, real assets, verification, deploy. Use for "build me an app/site/tool" requests that need frontend + backend + polish, not a single file.
---

# Full-Stack App

A one-prompt product is a sequence, not a page. This skill is the order of operations: each phase names the skill that owns it. Skipping a phase is how "built me an app" becomes a pretty page that saves nothing and runs nowhere.

## The sequence

```
1. SCOPE      what it is, who uses it, the 3 core screens/actions
2. SCAFFOLD   project-scaffold        runnable skeleton, env, start command
3. DATA       supabase-backend        schema, auth, storage - or none
4. UI         web-design | app-ui     the interface
5. ASSETS     generate_image          real imagery, icons, art
6. VERIFY     visual-qa + run it      looks right AND works
7. DEPLOY     deploy-vercel (etc.)    reachable by a link
```

Do the phases in order. You can merge them into fewer working passes, but never reorder: UI before data means rework; verify before assets means the verification sees placeholders.

## 1. Scope - two minutes, not a spec

Write down (in the chat or a short note): the 3 things a user can do, what data persists, whether accounts exist. If the request is ambiguous in a way that changes the architecture (multi-user? payments? offline?), use `ask_user` - otherwise decide and state your assumptions. Do not scope-creep beyond the request.

## 2. Scaffold - `project-scaffold`

Runnable on first try: one start command, `.env.example`, README, error boundary. Pick the simplest stack that fits: a single HTML file for a static site; Vite+React when it needs components/state; add a backend only if data persists.

## 3. Data - `supabase-backend` when anything persists

Accounts, saved content, shared data → Supabase: tables with RLS, auth, storage buckets. **Nothing persists → skip this phase entirely.** A to-do list that lives in localStorage does not need a database. Never add a backend "for later".

## 4. UI - `web-design` or `app-ui`, not both vibes

- Marketing/landing/portfolio → `web-design` (read `anti-generic.md` first)
- Dashboard/admin/data-heavy tool → `app-ui`
- Game → `game-2d` or `threejs-3d`; phone app → `mobile-app`; desktop → `desktop-app`

## 5. Assets - real ones, generated

Placeholders are the tell. Use `generate_image` for heroes, product shots, textures, icons, og-images; for video, `motion-video` builds promos/explainers/title cards in code and `video-direction` directs `generate_video` AI footage. Save into the project (`assets/`), reference relative paths. If generation isn't available on this account, fall back to the honest placeholder recipes in `web-design/references/imagery-motion.md` - never random photos mislabeled as content.

## 6. Verify - `visual-qa` plus actually running it

- `take_screenshot` the built result (375px and 1280px) and walk the checklist
- Run the real command from the README and do one full user action end to end: sign up, create a thing, see it saved, reload, see it still there
- `browser_read` a served page for `pageErrors` - silent JS errors are broken features

## 7. Deploy - `deploy-vercel` or the platform's path

Ship it where a link works. After deploy, load the live URL once - environment variables and asset paths are the two things that die between local and live.

## Done bar

A stranger could: open the link (or run one command), do the 3 scoped actions, and everything persists. The UI passed its skill's own checklist in a real screenshot, and no placeholder survived into the final render.

## Common failure patterns

| Symptom | Cause | Fix |
|---|---|---|
| Beautiful page, nothing works | UI built before data was decided | Reorder: data layer first, then UI |
| "Sign up" spins forever | Backend env vars never set | `.env.example` → real `.env`, document it |
| Looks done, screenshots blank/placeholder | Assets phase skipped | `generate_image` for real content |
| Works locally, dead live | Env/path differences | Load the deployed URL before done |
| Agent built 5 pages, none finished | Phases blurred together | Finish each phase before the next |
