---
name: online-store
description: Build a simple online store - product catalog, product pages, cart and checkout that ends in an order message or a payment link (GCash, Maya, QR Ph, COD) - without a heavy e-commerce platform.
---

# Simple online store

Build a store a small seller can run by themselves: they add products, buyers
add to cart, and orders reach the seller in a way they already use.

## Pages
1. **Catalog** - grid of product cards (photo, name, price in `₱`, "Add to
   cart"). Category filter and a search box once there are more than ~12 items.
2. **Product page** - photos, description, price, variants (size/color) as
   buttons, stock note, quantity, "Add to cart".
3. **Cart** - line items, quantity steppers, remove, subtotal, delivery fee
   note, "Checkout".
4. **Checkout** - name, mobile number, address/landmark, delivery or pick-up,
   payment choice (COD, GCash, Maya, bank transfer), order notes.
5. **Order placed** - order number, summary, and what happens next.

## Data
- Keep products in one editable place: `products.json` (id, name, price,
  images, variants, stock, category) so the seller edits one file.
- Keep the cart in `localStorage` so it survives a refresh.
- Order number: short and readable, e.g. `ORD-8K3F2Q`.

## Sending the order (pick what the user wants; ask if unclear)
- **Messenger / Viber / WhatsApp**: build a pre-filled message with the order
  summary and open the chat link.
- **Email or a form service** (Formspree, Google Forms) for a no-backend store.
- **Database** (Supabase) when they want an order list and stock tracking -
  use the supabase-backend skill for that part.

## Rules
- Prices are integers in pesos; format with `toLocaleString("en-PH")`.
- Never ask for or store card numbers. For card payments, link to the
  seller's payment page (PayMongo, PayPal) instead.
- Mobile first, fast images, accessible buttons and labels.
- Show clear empty states ("Your cart is empty") and errors.

## Finish
Preview the full flow: add two items, change quantity, check out, and confirm
the order summary is correct. List what the seller must fill in (products,
contact links, delivery fees).
