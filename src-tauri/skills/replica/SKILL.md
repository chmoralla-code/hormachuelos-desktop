---
name: replica
description: "Clone an app's features clean-room and make it yours: map, plan, rebuild, test, score, fix what its users hate, rebrand, launch, deploy. Use when the user wants to clone or copy an app, or build their own version of one."
---

# Replica: clone what an app does, then make it yours

Eleven stages, run in order. Each one writes into a `replica/` folder in the
project, and the next one reads what the last one wrote:

```
recon -> architect -> design -> build -> backend -> test -> diff -> entrepreneur -> brand -> launch -> deploy
```

Any stage also runs on its own. "/replica entrepreneur" on an app the user is
only thinking about cloning is a good way to find out if they should.

## Open the stage you are on

| stage | what it does |
| --- | --- |
| `recon` | Maps the app: screens, flows, components, data model, a feature matrix. From public pages, screenshots, store listings and the user's own account. |
| `architect` | Plans the stack, the database schema and the API. |
| `design` | Rebuilds the design system as tokens and component specs, with the user's own assets. |
| `build` | Rebuilds the app screen by screen from the recon map. |
| `backend` | Auth, database, payments, email and integrations. |
| `test` | Tests every flow for bugs, with Playwright where it can. |
| `diff` | Scores the clone against the original: feature parity and a layout diff. |
| `entrepreneur` | Reads what the app's users hate in real, linked reviews and turns it into fixes and an angle. |
| `brand` | A name, palette, logo brief and voice of its own, and a sweep for anything of the original left. |
| `launch` | Landing page, pricing and the store listing. |
| `deploy` | Ships it on the user's own domain, after a preflight. |

Open one with `use_skill {"name": "replica", "file": "stages/recon.md"}`
(and so on). Open only the stage you are on, and follow it as written. With no
stage named and no `replica/` folder yet, start with `recon`. With a
`replica/` folder, read what is in it and pick up at the next stage.

The stages were written for another agent, so read them this way:

- **`/replica-architect`** and the like name a stage: open
  `stages/architect.md`. The user may type `/replica architect`.
- **"template: X in this folder"** or **"start from X in this folder"**: the
  file is `templates/X`. Save it into the project with
  `use_skill {"name": "replica", "file": "templates/X", "save": "replica/"}`.
- **The Python tools** (`contrast.py`, `imgdiff.py`, `parity.py`,
  `reviews.py`, `sweep.py`, `listing.py`): save them once per project with
  `use_skill {"name": "replica", "file": "tools/", "save": "replica/tools/"}`.
  Every `python3 X.py`, `../replica-*/X.py` or `~/.claude/skills/...` path in
  a stage then means `replica/tools/X.py`. On Windows the command is `python`
  (or `py`). They need Python 3.8 or newer and nothing else, and none of them
  touch the network. No Python on the machine: do that check by hand and say
  so. Never install anything without asking.
- **"Claude"** in a stage means you.

## The rules, in every stage

- **Rebuild what the app does, never what it owns.** Features and flows,
  written fresh. Never its source code, private APIs, logos, icons,
  illustrations, copy, content or licensed fonts.
- **Public sources and the user's own account only.** Never log into anyone
  else's account, get past a paywall or login, or scrape against a site's
  terms. If the user's account terms forbid building a competitor, say so and
  stick to public sources.
- **Never invent anything.** No made-up reviews, quotes, ratings, numbers,
  trademark results or test results. Every review quote is verbatim and
  linked.
- **The user does the account steps.** They create accounts, buy domains,
  and enter passwords, cards and live keys. You write the exact steps.
- **Nothing ships under the original's identity, or without the user's go.**
  The brand sweep must be clean before deploy.
- Trademark and legal checks are screening, not advice. Say so when money is
  on the line.
