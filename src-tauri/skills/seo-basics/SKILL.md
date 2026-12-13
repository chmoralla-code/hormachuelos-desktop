---
name: seo-basics
description: Make a website easy to find on Google and look good when shared on Facebook/Messenger - titles, meta descriptions, Open Graph images, headings, sitemap, robots.txt and speed basics.
---

# SEO basics

## Every page
- A unique `<title>` (50-60 characters: what it is + brand) and
  `<meta name="description">` (120-160 characters, written to make people
  click). Include the main keyword and the place if local
  ("Cake shop in Cebu City").
- `<html lang="en">` (or `fil`), `<meta name="viewport" content="width=device-width, initial-scale=1">`,
  and a favicon.
- One `<h1>` per page, then `<h2>`/`<h3>` in order. Real text, not text
  inside images.
- Images: descriptive file names and `alt` text; compressed (WebP), with
  width and height set.
- Descriptive link text ("See our menu", not "click here").

## Sharing previews (Facebook, Messenger, Viber)
- `og:title`, `og:description`, `og:url`, `og:type`, and `og:image`
  (1200x630, under 1 MB, an absolute https URL). Add `twitter:card` =
  `summary_large_image`.
- Remind the user they can refresh Facebook's cached preview with the
  Facebook Sharing Debugger after deploying.

## Site files
- `robots.txt` allowing crawling and pointing to the sitemap.
- `sitemap.xml` listing every public page with its full URL (generate it in
  the build for frameworks that support it).
- A canonical link on each page (`<link rel="canonical" href="...">`).

## Local business extras
- Name, address, phone and opening hours as plain text on the page, plus
  `LocalBusiness` JSON-LD structured data.
- Suggest the user set up a Google Business Profile and Google Search
  Console, and submit the sitemap there.

## Speed matters for ranking
Keep the page light - see `speed-up-site`. Check the result with
Lighthouse / PageSpeed Insights and report the scores.
