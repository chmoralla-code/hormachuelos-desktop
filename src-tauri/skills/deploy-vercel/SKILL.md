---
name: deploy-vercel
description: Put a website or web app live on the internet with Vercel (or Netlify) - build settings, environment variables, a custom domain, and fixing failed deploys.
---

# Deploy to Vercel

## Before deploying
- Make sure it builds locally: run the project's build (`npm run build`)
  and fix every error first. A plain HTML site needs no build.
- List the environment variables the app reads (`.env`, `.env.local`).
  These must be added on Vercel - they are not uploaded from the PC.
- Check `.gitignore` covers `node_modules`, `.env*`, build output.

## Deploy
Two ways - pick what fits the user:
1. **Vercel CLI** (fastest): `npx vercel` in the project folder, log in when
   asked (the user clicks the link), accept the detected settings. Then
   `npx vercel --prod` for the live URL. Add variables with
   `npx vercel env add NAME production` or on the dashboard.
2. **GitHub**: push the project to a GitHub repo, then on vercel.com
   "Add New Project" -> import the repo. Every later push deploys itself.

Framework settings are usually detected (Next.js, Vite, Astro, plain HTML).
For Vite/React: build command `npm run build`, output folder `dist`.
For single-page apps with client routing, add a rewrite so every path serves
`index.html` (`vercel.json`: `{"rewrites":[{"source":"/(.*)","destination":"/"}]}`).

## Custom domain
- Vercel dashboard -> Project -> Settings -> Domains -> add the domain.
- At the domain seller (e.g. GoDaddy, Namecheap, dot PH), set the records
  Vercel shows (an `A` record for the root, a `CNAME` for `www`). It can take
  minutes to a few hours. HTTPS is automatic.

## When a deploy fails
- Open the build log; the first red error is the cause. Common ones:
  missing environment variable, a file name's upper/lower case differing from
  the import (Vercel is case-sensitive, Windows is not), a dependency only in
  `devDependencies` that the build needs, wrong Node version (set
  `"engines": {"node": "20.x"}`).
- After fixing, deploy again and open the live URL to check it really works.

## Report
Give the user the live URL, what to do to update it later, and which
variables they must keep secret.
