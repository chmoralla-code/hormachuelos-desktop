---
name: api-integration
description: Connect a site or app to outside services - Messenger/Facebook, Google Sheets, email sending, SMS, maps, AI APIs, webhooks - with keys kept safe, errors handled and limits respected.
---

# API integration

## Plan it
- Find the service's **official docs** (use web search) and check the
  current auth method, endpoints and limits - APIs change; do not rely on
  memory.
- Decide where the call runs: anything needing a secret key runs on a
  server or serverless function, never in the browser.
- Ask the user for test/sandbox credentials first.

## Build it
- One small module per service (e.g. `lib/sheets.ts`) with typed functions
  (`appendOrder(order)`), so the rest of the code never handles raw HTTP.
- Read keys from environment variables; document each one in `.env.example`.
- Always: a timeout, a check of the HTTP status, a clear error message, and a
  retry with backoff for rate limits (429) and temporary errors (5xx).
- Webhooks you receive: verify the signature, answer fast (200), do the slow
  work after, and make handling idempotent (the same event may arrive twice).

## Common services
- **Email**: Resend, Brevo or SendGrid API (not raw Gmail SMTP passwords);
  set up the sender domain's SPF/DKIM so mail is not marked spam.
- **Google Sheets**: a service account with the sheet shared to its email,
  or Apps Script as a simple webhook.
- **Messenger/Facebook**: a Meta app, Page access token, webhook verify
  token; respect the 24-hour messaging window.
- **SMS (PH)**: Semaphore or similar local providers; sender name approval
  takes time.
- **Maps**: Google Maps/Places with the key restricted to the site's domain.
- **AI APIs**: keep the key server-side, stream long answers, cap tokens and
  handle rate limits.

## Finish
- Test with real (sandbox) calls and show the result; then remind the user
  which keys to add on their hosting before going live.
