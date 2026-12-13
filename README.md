# Reloom.Site

The marketing site for Reloom, served at [reloomapp.com](https://reloomapp.com). The app itself lives at `my.reloomapp.com`.

Plain HTML and CSS with no build step. Everything that is published is in `public/`.

| Path | What it is |
| --- | --- |
| `public/index.html` | Landing page and private-beta waitlist form |
| `public/privacy.html` | Privacy notice for the waitlist and this site |
| `public/confirmed.html` | Landing page after a visitor confirms their email (double opt-in) |
| `public/404.html` | Not-found page |
| `public/signup.js` | Submits the waitlist form to Brevo in the background |
| `public/_headers` | Security headers, applied by Cloudflare |
| `public/img/` | App screenshots, light and dark |
| `public/fonts/` | Self-hosted Fraunces and Inter (SIL Open Font License) |

## Preview locally

```sh
npx --yes serve public
```

## Deploy

Cloudflare Workers Builds deploys every push to `main` with `npx wrangler deploy`. `wrangler.jsonc` serves `public/` as static assets, with no Worker script.

## Waitlist

The waitlist is a Brevo list with double opt-in. The form's `action` in `public/index.html` is the Brevo form endpoint (`https://<id>.sibforms.com/serve/<form-id>`). After confirming, visitors land on `/confirmed`.

## Legal details

The operator (Nieuwe Bladzijde) and contacts (support@ and privacy@reloomapp.com) match the app's legal texts (TheBlueSky/Afterglow#69). Change them together, and update the date in `public/privacy.html` when its text changes.

## Content contract

The site is moving to CMS-managed content ([`docs/content-platform-design.md`](docs/content-platform-design.md)). The `/content/v1` contract that the site and the app share is in [`contract/`](contract/README.md), checked by `scripts/content/`. `npm test` runs its tests (Node 24).
