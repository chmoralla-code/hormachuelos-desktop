---
name: wordpress-shopify-help
description: Help with WordPress, WooCommerce and Shopify sites - themes, pages, plugins/apps, custom code snippets, Liquid and PHP edits, product setup, and fixing common problems safely.
---

# WordPress and Shopify help

## First, find out how the user works
- Do they edit through the **dashboard** (most users) or have the theme
  **files** in a project folder? Give dashboard click-paths for the first,
  real file edits for the second.
- Ask for the site URL and what plan/host they use only if it matters.

## WordPress / WooCommerce
- Never edit a parent theme directly - use a **child theme** or the
  "Code Snippets" plugin for PHP, and Appearance -> Customize -> Additional CSS
  for styling. Theme updates erase direct edits.
- Prefer a well-known plugin over custom code for big features (forms:
  WPForms/Fluent Forms; SEO: Yoast/Rank Math; cache: LiteSpeed/WP Rocket;
  security: Wordfence). Too many plugins slow the site - suggest removing
  unused ones.
- PHP snippets: use proper hooks (`add_action`, `add_filter`), prefix
  function names, check `function_exists`. Always tell them to back up
  first (UpdraftPlus or the host's backup).
- White screen / "critical error": disable the last plugin added (rename its
  folder via the host's file manager) or turn on `WP_DEBUG_LOG` to read the
  error.
- WooCommerce PH: GCash/Maya through a PayMongo or Xendit plugin; set
  currency to PHP, shipping zones per region.

## Shopify
- Edit code only in a **duplicate theme** (Online Store -> Themes -> ...
  -> Duplicate), preview, then publish.
- Liquid: sections and blocks with `{% schema %}` so the user can edit
  content in the theme editor; use `{{ product.price | money }}`.
- Prefer Shopify settings and trusted apps for features; custom code for
  small layout and style changes.
- PH payments: check which gateways their store supports (PayMongo/Xendit
  apps, or manual GCash/bank instructions as a manual payment method).

## Always
- Give step-by-step instructions matching the exact menu names, and say
  how to undo a change.
