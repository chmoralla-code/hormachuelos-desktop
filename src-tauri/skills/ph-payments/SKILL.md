---
name: ph-payments
description: Add Philippine online payments to a site or app - GCash, Maya, QR Ph, cards and bank transfer through PayMongo (or Xendit), with checkout, webhooks and order status done safely.
---

# Philippine payments (PayMongo first)

## Pick the setup
- **PayMongo** is the default: GCash, Maya, QR Ph, cards, GrabPay, bank
  (BillEase/online banking where enabled). Xendit is the alternative if the
  user already uses it.
- Ask the user for their **test** keys first (`pk_test_...`, `sk_test_...`).
  Live keys only after everything works in test mode.
- No backend yet? Payments need one - the secret key must never be in the
  browser. Use a serverless function (Vercel/Netlify function, Supabase Edge
  Function) or the project's existing server.

## Checkout (recommended: Checkout Session)
1. Server endpoint creates a session: `POST https://api.paymongo.com/v1/checkout_sessions`
   with Basic auth (`sk_...` as the username, empty password), line items in
   **centavos** (₱99.00 = 9900), `payment_method_types` (e.g. `["gcash","paymaya","qrph","card"]`),
   `success_url`, `cancel_url`, and your order id in `metadata`/`reference_number`.
2. Save the order first with status `pending` and the session id.
3. Redirect the buyer to the session's `checkout_url`.

## Confirm payment (webhook - never trust the success page alone)
- Create a webhook for `checkout_session.payment.paid` (and `payment.failed`)
  pointing to a server endpoint.
- Verify the `Paymongo-Signature` header with the webhook secret (HMAC
  SHA256 over `timestamp.rawBody`), reject anything that fails.
- Look up the order by session id/reference, then mark it `paid` **once**
  (ignore repeats - webhooks can arrive twice). Deliver the product there.
- The success page only shows "processing" until the order reads `paid`.

## Rules
- Amounts: integers in centavos; compute totals on the server from your own
  prices, never from what the browser sends.
- Keep `sk_` keys and the webhook secret in environment variables.
- Show prices with ₱ and two decimals; show clear "Payment failed - try
  again" states.
- Test the full flow in test mode (PayMongo test cards and the test GCash
  page) before switching keys to live.
