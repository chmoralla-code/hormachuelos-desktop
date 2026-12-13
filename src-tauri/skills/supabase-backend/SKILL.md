---
name: supabase-backend
description: Add a Supabase backend to a website or app - database tables, row level security, sign-up/log-in, file storage and reading/writing data from the frontend with supabase-js.
---

# Supabase backend

## Before writing code
- Ask the user for their Supabase **project URL** and **anon (publishable)
  key** - both are safe to put in frontend code. Never ask for, use or store
  the **service_role** key in anything that runs in a browser or app.
- If they have no project yet, tell them to create one at supabase.com
  (free tier) and paste the URL and anon key.

## Database
- Write schema changes as SQL files in `supabase/migrations/` with a
  timestamped name, and tell the user to run them in the Supabase SQL editor
  (or `supabase db push` if the CLI is set up).
- Every table gets: `id uuid primary key default gen_random_uuid()`,
  `created_at timestamptz default now()`, and `user_id uuid references
  auth.users` when rows belong to a person.
- **Always enable Row Level Security** and add policies. Typical:
  - users read/write their own rows: `using (user_id = auth.uid())`
  - public read of a catalog: `for select using (true)`
- Use `check` constraints for money and status fields.

## Frontend (supabase-js v2)
- Load from npm or `https://esm.sh/@supabase/supabase-js@2`.
- `const supabase = createClient(URL, ANON_KEY)`.
- Auth: `signUp`, `signInWithPassword`, `signOut`, `getSession`,
  `onAuthStateChange`. Show friendly error messages.
- Data: `from('table').select() / insert() / update().eq() / delete().eq()`;
  always check `error`.
- Files: `storage.from('bucket').upload(path, file)`; make buckets private
  unless the files are meant to be public.

## Rules
- Validate on the server with RLS and constraints, not only in the browser.
- Never put secrets or the service_role key in the frontend or in git.
- Keep one `supabase.js` module that creates the client; import it everywhere.

## Finish
Walk the user through: running the SQL, turning on email auth if needed, and
testing sign-up plus one insert/select in the preview.
