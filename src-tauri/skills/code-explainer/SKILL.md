---
name: code-explainer
description: Use when the user asks what code or a project does, how it works, or wants to learn - explain clearly for their level, from a whole-project overview down to one confusing line.
---

# Code explainer

## Find their level
- From how they write, guess: beginner, some experience, or developer. If
  unclear and it matters, ask once. Beginners get plain words and everyday
  comparisons; developers get precise terms.
- Answer in the language they used (Taglish is fine).

## Whole project
1. One or two sentences: what the project is and what it does for its users.
2. The stack: framework, language, database, hosting - with one line each on
   what that piece is for.
3. A short map of the folders and the few files that matter most
   (entry point, routes/pages, data, config). A small diagram helps.
4. How a typical action flows: e.g. "user clicks Order -> `CheckoutButton`
   calls `/api/orders` -> saves to Supabase -> sends the email".
5. How to run it locally, from the project's own scripts.

## A file or a piece of code
- Say what it does overall first, then walk through it in order, in small
  chunks. Quote the lines you are talking about.
- Explain the "why", not just the "what" ("this `useEffect` runs once when
  the page opens, to load the products").
- Point out anything risky or unusual you notice, gently.

## Rules
- Read the actual code first (`read_file`, `grep`) - never explain from a
  guess about what a file probably contains.
- Do not change code while explaining unless the user asks.
- End with an offer of the next useful step (try changing X, add a comment,
  refactor Y) when it helps them learn.
