---
name: security-check
description: Check a website, app or backend for common security holes - exposed API keys, open databases (Supabase RLS), unprotected admin pages and APIs, injection, weak auth - and fix them.
---

# Security check

Work through the list, fix what you find, and report it plainly. Never
print a found secret in full - show only its first few characters.

## 1. Secrets
- `grep` the project for keys and passwords: `sk_`, `secret`, `password`,
  `api_key`, `token`, `service_role`, `PRIVATE KEY`, long random strings.
- Secrets must be in environment variables, `.env*` in `.gitignore`, and
  never in frontend code. If one was committed or deployed, tell the user to
  **rotate it** (make a new key, delete the old) - removing it from the code
  is not enough.

## 2. Database
- Supabase: every table in an exposed schema has **RLS enabled** with
  policies; no policy is `using (true)` for writes; the service_role key is
  only on the server. Use the `supabase` skill for details.
- Firebase: security rules are not open (`allow read, write: if true`).
- SQL built from user input uses parameters, never string concatenation.

## 3. Access
- Admin pages and API routes check the logged-in user **on the server**,
  not just by hiding a button.
- Users can only read/change their own data (try changing an id in a
  request).
- Passwords handled by a proper auth service; no plain-text passwords.

## 4. Input and output
- Validate input on the server (types, lengths, allowed values).
- No user text inserted as raw HTML (`innerHTML`, `dangerouslySetInnerHTML`)
  without sanitizing - XSS.
- File uploads: check type and size; store outside public folders or in a
  private bucket.

## 5. Payments and webhooks
- Prices computed on the server; webhook signatures verified; orders marked
  paid only by the verified webhook.

## Report
List each finding as: risk (high/medium/low), where, what could happen, and
what you fixed or what the user must do.
