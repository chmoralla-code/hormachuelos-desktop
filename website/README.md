# Hormachuelos — website

The one-page sales site. Plain HTML + CSS — **no build step, no dependencies**.
Open `index.html` in a browser and it works. The account pages pull the
Supabase client from a CDN, so those need internet.

## Preview locally

```powershell
cd website
python -m http.server 4173
```

Then open <http://127.0.0.1:4173>.

## Files

| File                                           | What it is                                  |
| ---------------------------------------------- | ------------------------------------------- |
| `index.html`                                   | The page content (text, sections, buttons)  |
| `about.html`                                   | The story, the why, and contact links         |
| `style.css`                                    | All the looks — sky, glass cards, animation |
| `player.js`                                    | The recordings player: sound, play, zoom, expand |
| `media/*.mp4` + `media/*.jpg`                  | The computer-use recordings and their posters |
| `login.html` / `register.html` / `account.html`| Log in, sign up, your account               |
| `pay.html`                                     | Step 2 - payment: the GCash QR, the receipt, the wait note |
| `track.html`                                   | Order status: what was sent, pending or approved |
| `checkout.js`                                  | Drives both: the receipt upload, the order, the tracker |
| `checkout.css`                                 | Styles for the payment and order pages      |
| `auth.js`                                      | The Supabase client + friendly error words  |
| `auth.css`                                     | Styles for the account pages                |
| `assets/sky.jpg`                               | Background photo (Pexels, free to use)      |
| `assets/favicon.png`                           | Tab icon                                    |

## The plans

Four monthly plans, AI usage included (prices live in `index.html`):

| Plan     | Price  | Usage         |
| -------- | ------ | ------------- |
| Plus     | $5/mo  | generous      |
| Pro      | $10/mo | 2× Plus usage |
| Pro 5x   | $25/mo | 5× Plus usage |
| Pro 10x  | $50/mo | 10× Plus usage |

The app models the same four tiers in `src-tauri/src/usage.rs` (`PLAN_TIERS`),
with the Plus budget as the base.

## The download button

The hero has a **Download for Windows** button that serves the installer
straight from the site: `downloads/HORMACHUELOS_0.1.0_x64-setup.exe` (2.6 MB).

To ship a new version:

1. Build the installer: `npm run tauri build` (from the project root).
2. Copy the fresh file from
   `src-tauri/target/release/bundle/nsis/HORMACHUELOS_<version>_x64-setup.exe`
   into `website/downloads/`.
3. Point the button's `href` in `index.html` at the new file name, then delete
   the old one.

The installer is committed to the repo on purpose, so every host (including
GitHub Pages) can serve it. If it ever gets too big for the repo, upload it to
GitHub Releases instead and put that download URL in the `href`.

## Accounts (Supabase)

The **Log in** / **Sign up** buttons in the top bar now go to `login.html` and
`register.html`, backed by the Supabase project `harkwgkotfovpsctoxuy`
("H-O-R-M-A-C-H-U-E-L-O-S"). `account.html` shows who is signed in and lets
them sign out.

- `auth.js` holds the project URL and the **publishable** key. Both are public
  by design (they ship in the page). Never put the service/secret key or any
  account-management token in there.
- Email confirmation is **off for now**: signing up logs you in right away,
  no email needed. Before launch, connect a custom SMTP sender
  (Dashboard → Auth → SMTP) and turn **Confirm email** back on — otherwise
  nobody can verify that an address is theirs.
- If the site ever moves to a new domain, update **Site URL** and **Redirect
  URLs** in the Supabase dashboard (Auth → URL Configuration) to match.

## Before you publish — replace the 4 checkout links

Each **Choose** button points to a placeholder link. The same four links appear
in `index.html` (pricing cards) and `account.html` (the **Change plan** block,
shown to signed-in users so they can upgrade or switch while already on a
plan). Replace them in **both** files with the real checkout URLs:

| Button         | Placeholder                                  |
| -------------- | -------------------------------------------- |
| Choose Plus    | `https://gumroad.com/l/hormachuelos-plus`    |
| Choose Pro     | `https://gumroad.com/l/hormachuelos-pro`     |
| Choose Pro 5x  | `https://gumroad.com/l/hormachuelos-pro-5x`  |
| Choose Pro 10x | `https://gumroad.com/l/hormachuelos-pro-10x` |

### Example: Gumroad in 3 steps

1. Create an account on [gumroad.com](https://gumroad.com) and add a product.
2. Name it **Hormachuelos Plus**, set the price to **$5/month** and mark it as a
   subscription. Repeat for **Pro** ($10/month), **Pro 5x** ($25/month) and
   **Pro 10x** ($50/month) — four products, one per button.
3. Copy each product link and paste it over the matching placeholder.

## Deploy it (Vercel)

The live site is **<https://hormachuelos.vercel.app>** (Vercel project
`hormachuelos`). One command deploys the current state of this folder:

```powershell
powershell -ExecutionPolicy Bypass -File website\deploy.ps1
```

The Vercel project expects the site to arrive inside a `website` folder, so
the script stages this folder into a temporary parent folder
(`%TEMP%\horma-deploy\website`) and deploys from there — deploying this folder
alone does not work; always use the script. One-time setup per machine:
`npm i -g vercel` and `vercel login`.

## Notes

- After editing `style.css` or `auth.css`, bump the `?v=` number in the pages
  that link them (`style.css?v=8` → `?v=9`, `auth.css?v=1` → `?v=2`) so
  browsers fetch the new files.
- The sky photo is free for commercial use (Pexels). To swap it, just replace
  `assets/sky.jpg` with any photo — the CSS scales and crops it automatically.
- The landing page has two small scripts: an inline one that swaps the header
  button to **Account** when someone is signed in, and `player.js`, which runs
  the three recordings in the computer-use section (play and pause, zoom and
  drag, expand). The reel in the middle of the screen starts on its own with
  its music; browsers only allow sound after a real gesture, so when the music
  is refused the picture plays silently behind a "Tap for sound" pill until the
  reader touches the page. Everything else is plain HTML and CSS. The account
  pages use the Supabase client for log in / sign up / sign out.
