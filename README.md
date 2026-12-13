# Reloom.Site

The marketing site for Reloom, served at [reloomapp.com](https://reloomapp.com). The app itself lives at `my.reloomapp.com`.

A static site built with [Astro](https://astro.build) from the content in `content/`. That content is published by the CMS, Orchard Core in the `Reloom.Cms` repository, which commits it here ([`docs/content-platform-design.md`](docs/content-platform-design.md)). Its legal history starts at `beta-2`, the release in force on staging, followed by `beta-3` (`privacy-v4`). It has no plans yet.

| Path | What it is |
| --- | --- |
| `content/v1/` | The published `/content/v1` snapshot: legal documents, releases, plans, site settings. The app reads it from the live site. Copied into the build byte for byte. |
| `content/site/en/` | The site's own wording: `home.json` (homepage), `pages.json` (legal page phrases, confirmation and not-found pages, footer) |
| `contract/` | The `/content/v1` JSON Schemas, examples and rules ([`contract/README.md`](contract/README.md)) |
| `scripts/content/` | The contract checker and the one-off seed export from the app |
| `src/pages/` | The homepage, `/[kind]` (current legal document), `/[kind]/v[n]` (each version), `/confirmed`, the 404 page |
| `src/components/`, `src/layouts/`, `src/styles/` | The design: components, the page frame, one stylesheet |
| `src/integrations/content.mjs` | Checks `content/v1` before every build and copies it into `dist/` |
| `public/` | Files served as they are: icons, the mark (`img/reloom-mark.svg`), `_headers`, font licences, `.well-known/` |

## Work on it

Node 24.

```sh
npm install
npm run dev       # http://localhost:4321, rebuilds as you edit
npm run build     # into dist/
npm test          # the contract's tests
```

`npx wrangler dev` serves `dist/` the way Cloudflare does, with `_headers` applied. Restart it after each build.

Colours are the app's "Aubergine + lilac" palette, light and dark, following the visitor's system setting; they are the custom properties at the top of `src/styles/global.css`. The mark is the app's `assets/brand/reloom-mark.svg`, drawn in the text colour. Fonts (Noto Serif Display and Open Sans, SIL Open Font License) come from Fontsource and are bundled by the build. The page has no inline scripts or styles: the Content-Security-Policy in `public/_headers` allows only the site's own files and Brevo.

## Deploy

Cloudflare Workers Builds builds and deploys every push to `main`. `wrangler.jsonc` serves `dist/` as static assets, with no Worker script.

- Build command: `npm run build`
- Deploy command: `npx wrangler deploy`
- Build variable `CONTENT_PREVIOUS_INDEX=https://reloomapp.com/content/v1/index.json`: the build fails if a file already published has changed or gone. Without it the build only warns. For the very first publish, when the index doesn't exist yet, also set `CONTENT_FIRST_PUBLISH=true`, then remove it.

`/content/v1` is published: `astro.config.mjs` has `content({ publish: true })`, so the build copies `content/v1` into `dist/` and checks it against the live index. Published files can never change, so it was switched on only once the CMS export reproduced `content/v1` byte for byte. With `publish: false` the build would check `content/v1` against the contract only and leave it out of `dist/`.

## Waitlist

The waitlist is a Brevo list with double opt-in. The form's `action` in `src/components/WaitlistForm.astro` is the Brevo form endpoint (`https://<id>.sibforms.com/serve/<form-id>`). After confirming, visitors land on `/confirmed`. The privacy information for it is the `#waitlist` section of the Privacy Policy.

## Content contract

`content/v1` follows the contract in [`contract/`](contract/README.md). `npm run content:check` checks a snapshot; every build runs the same check.
