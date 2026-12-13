---
name: landing-page-ph
description: Build a fast, mobile-first landing page for a Philippine small business or product - hero, offer, social proof, pricing in pesos, and a clear call to action (Messenger, GCash, order form).
---

# Landing page for a Philippine business

Build a single-page site that sells one thing well and loads fast on a budget
Android phone over mobile data.

## Structure (top to bottom)
1. **Hero** - the business name, one line saying what they get and why it is
   better, a real product photo or a clean illustration, and ONE main button
   ("Order now", "Message us", "Book a slot").
2. **Offer / menu / services** - cards with a photo, name, short line and the
   price in pesos written as `₱1,250` (peso sign, comma thousands, no decimals
   unless needed).
3. **Why us** - three to four short points (fast delivery, COD, freshly made,
   licensed, etc.). Use what the user told you; never invent claims.
4. **Social proof** - testimonials or "as seen on" only if the user provided
   them. Otherwise leave a clearly marked placeholder section they can fill.
5. **How to order** - numbered steps. Prefer channels Filipinos use:
   Facebook Messenger link (`https://m.me/<page>`), a GCash/Maya QR image,
   Viber/WhatsApp, or a simple order form.
6. **Location & hours** - address, landmark, a Google Maps embed or link,
   opening hours, delivery areas.
7. **Footer** - business name, contact number, Facebook page, copyright year.

## Rules
- Mobile first: design at 360px wide, then scale up. Tap targets at least 44px.
- One file (`index.html`) with inline CSS unless the project already has a
  structure - then follow it.
- Fast: compress images, `loading="lazy"` on everything below the hero, no
  heavy frameworks for a single page, system fonts or one Google Font.
- Language: match the user (English, Filipino or Taglish). Keep sentences short.
- Colors: pick two brand colors plus neutrals; make sure text contrast is
  readable in sunlight.
- Add `<meta name="viewport">`, a descriptive `<title>`, a meta description
  and Open Graph tags so the page looks good when shared on Facebook.
- Never collect card numbers. Payments go through the user's own channels.

## Finish
Open the page in the preview, check it at phone width, and tell the user what
to replace (photos, prices, links) before they publish.
