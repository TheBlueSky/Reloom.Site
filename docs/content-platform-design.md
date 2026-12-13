# Content platform: design

Status: **Draft for review** · December 2026

## 1. Why

Today the marketing site is hand-edited HTML. The app's shared content is code (`src/content/*.ts` in the Reloom app) or JSON files loaded with `npm run legal:import` and `npm run subscriptions:import` on the server. Only a developer with server access can change a policy or a plan. That works for the private beta, but it won't last once paid plans launch and a non-technical partner manages the content.

This design makes one system, the CMS, the **single source of truth** for public content and customer-facing configuration. The static marketing site publishes it. The app reads it from there.

## 2. Goals and non-goals

**Goals**

- A non-technical editor publishes policies, plan tiers, site details and marketing copy, with no code, `npm` commands or server access.
- One source of truth for each piece of content. Nothing is copied by hand between the site and the app.
- The marketing site stays static on Cloudflare, with near 24/7 availability.
- The app applies published content automatically. App admins can see it but can't edit or approve it.
- Approval before publishing isn't needed now, but it can be switched on later without changing the design.
- Published policy versions and plan catalogs never change. Consent records and paid commitments stay valid.

**Non-goals (for now)**

- Showing a publish's progress ("live on site", "applied in app") in the CMS. Build failures reach the developer, who tells the editor.
- More than one language. The contract has room for it from the start (section 6.6), but only English is allowed for now.
- Operational settings such as enforcement thresholds and AI provider settings (see section 12).
- Signing content files (see section 10).

## 3. Overview

```
Editor ──► CMS: Orchard Core at cms.reloomapp.com (same host as the app, separate service)
             │  "Publish to site": check, lock, export a snapshot, commit to GitHub
             ▼
       GitHub: TheBlueSky/Reloom.Site, folder content/   (main = production, staging = staging)
             │  push
             ▼
       Cloudflare Workers Builds: npm run build  →  wrangler deploy  →  notify-app
             │                                                             │
             ▼                                                             ▼ signed POST
       reloomapp.com (static)                                  my.reloomapp.com/api/content/notify
         pages for people: /, /pricing, /legal/…                   │
         files for the app: /content/v1/…  ◄─────── fetch ─────────┘
                                                    check hashes, store append-only, apply on effective dates

       Cron Worker (daily 00:00 UTC) ──► deploy hook ──► rebuild, so pages switch on effective dates
```

Each component has one job:

| Component | Job | Effect if it's down |
| --- | --- | --- |
| CMS | Editing, locking, exporting | Nobody can publish. The site and app carry on. |
| GitHub `content/` | Holds published snapshots: history, audit trail, a backup of everything published | Nobody can publish. |
| Workers Builds | Builds and deploys the site, then notifies the app | The previous version of the site stays live. |
| reloomapp.com | Pages for visitors, files for the app | The app carries on with the content it already stored. |
| App | Stores what it read, enforces it | Unrelated to content. |

The app never needs the site to start up or to answer a request. It needs the site only when it reads new content.

## 4. Publishing flow

### 4.1 Edit (CMS)

- The editor works on drafts, with Orchard's own editing screens. Saving a draft triggers nothing.
- Orchard's **Publish** button marks an item as ready to go on the site. It doesn't put anything on the site by itself: only **Publish to site** does (section 4.2), and it takes the Orchard-published version of each item.
- Orchard's field settings check simple things, such as required fields, when a draft is saved. The Reloom rules (section 7.3) run when the editor clicks **Publish to site**, and their errors show in the CMS, not in a failed build.

### 4.2 Publish to site (CMS)

**Publish to site** is one explicit action that covers the whole site. It's guarded by the `PublishSite` permission, so five edits produce one build.

1. **Check.** The Markdown uses only what section 6.5 allows, every reference resolves (for example, a release points at document versions that exist), and the effective-date rules hold (section 8).
2. **Export.** The CMS writes the snapshot: every file in the `/content/v1` contract (section 6), byte for byte, plus `index.json` with each file's SHA-256 hash. It also writes the content the site pages need (section 6.4). The snapshot replaces the **whole** `content/` folder, so a hand edit there never survives the next publish.
   - An item published before is written from the **bytes stored when it was locked**, never rendered again. A change to the exporter, or to the Markdown library it uses, can't change a published file.
   - Only new items are rendered from their Markdown.
3. **Commit.** All files go into **one** commit on `main` (or `staging`) through the GitHub API. The token can only write to `TheBlueSky/Reloom.Site`.
4. **Lock.** Every new versioned item in this publish is recorded as locked, together with its path, hash and bytes. From then on the CMS refuses to edit, unpublish or delete it (section 7.3).
5. **Report.** The action runs while the editor waits. If any step fails, the CMS shows an error, and nothing is locked or committed. The lock is saved only after the commit succeeds; if saving it fails, running **Publish to site** again produces the same files and saves it.

Later approval works by narrowing who holds Orchard's **Publish** permission and `PublishSite`. For example, an Editor role writes drafts, and an Approver role publishes them in Orchard and then to the site. Nothing else changes.

### 4.3 Build and deploy (Cloudflare)

The commit triggers the Workers Builds pipeline that already exists.

- **Build command:** `npm run build`.
  - Astro builds the pages from `content/`.
  - The contract files are copied **verbatim** to `dist/content/v1/`. They are never re-serialised, so their hashes stay valid.
  - The build stops if (a) a file's hash doesn't match `index.json`, or (b) a versioned file already listed in the live `https://reloomapp.com/content/v1/index.json` now has a different hash. If the live site can't be reached, the build fails rather than skip that check.
- **Deploy command:** `npx wrangler deploy && node scripts/notify-app.mjs`. Deploys are atomic: a failed build leaves the previous version live.
- **Notifications:** Workers Builds failure notifications must be enabled and must reach the developer.

### 4.4 Notify the app

`scripts/notify-app.mjs` runs only after a successful deploy.

```
POST https://my.reloomapp.com/api/content/notify
X-Reloom-Timestamp: 1765497600
X-Reloom-Signature: sha256=<hex HMAC-SHA256(secret, timestamp + "." + body)>

{ "indexSha256": "<hash of the deployed index.json>" }
```

- The notification never carries content. The app fetches from the public site, so it sees what visitors see.
- The script retries with a growing delay: 5 attempts over about 2 minutes. If every attempt fails, the build is marked failed. The site is already live, so the failure only signals that the app didn't hear about it.
- The script runs on every deploy, including code-only changes. Syncing is idempotent, so this does no harm.
- The signature stops abuse, but even a forged notification can only make the app fetch from its own configured site.

### 4.5 The app syncs

The app always uses the same sync, whatever starts it: the notification, the admin **Sync now** button, or app startup.

1. Check the signature and reject timestamps more than 5 minutes off. Reply `202` and run the sync in the background.
2. Fetch `{CONTENT_BASE_URL}/content/v1/index.json`. If the notification included a hash and it doesn't match, retry a few times. Cloudflare may still be serving the previous file.
3. For each entry the app hasn't stored, fetch the file and check its SHA-256 against the index. Then check it against the schema and its references.
4. Store new items in append-only tables, recording the hash, the publish ID and when the app read them. Each sync is all-or-nothing: either everything in the index is stored, or nothing is.
5. If an entry the app already holds arrives with a **different** hash, reject the whole sync and alert the developer. Rejections go through the app's usual error channel, using fixed labels only.
6. Releases take effect on their own `effectiveAt`. The app compares that date itself and fetches nothing at that moment.

**Startup sync.** One sync runs in the background after the app starts and never delays startup. It covers notifications missed while the app was being deployed or restarted. If it fails, the app runs on what it already stored.

**No polling.** There are no regular checks. Missed notifications are covered by retries, the failed build, the startup sync and the admin view (section 9.3).

### 4.6 Effective-date rebuilds

A static page can't switch to a new version on its own. A small Cron Worker (`reloom-site-scheduler`) calls the Workers Builds deploy hook every day at 00:00 UTC. Effective dates are limited to 00:00 UTC (section 8), so pages switch within minutes of a release taking effect. The hook URL is a secret of that Worker. Staging has its own hook.

## 5. Environments

| | Production | Staging |
| --- | --- | --- |
| CMS action | Publish to site | Publish to staging |
| Git branch | `main` | `staging` |
| Site | `reloomapp.com` | `staging.reloomapp.com`, behind Cloudflare Access |
| App | `my.reloomapp.com` | the staging app, with `CONTENT_BASE_URL` pointing at the staging site and an Access service token |

Publishing to staging is how the editor sees a new tier or policy inside the app before it goes live. Items are locked only when they are published to **production**. On staging they stay editable, so a version on staging can change between two publishes. To allow that, the staging build skips the comparison against the live index. The staging app runs with `CONTENT_ALLOW_REPLACE=true`, which replaces a changed version and logs it, instead of rejecting the sync. Production never sets it.

## 6. The `/content/v1` contract

Every file is JSON with `"schemaVersion": 1` and a `type`. Every versioned item is immutable once published. Content that changes over time, such as site details, gets a new version on each publish that changes it, and the index points to the current one.

Text meant for people carries a `locale`, and each language is its own immutable file (section 6.6). Text with formatting uses the inline format in section 6.5.

**The contract is implemented** in this repo; see [`contract/README.md`](../contract/README.md).
- `contract/v1/*.schema.json` give each file's shape.
- `scripts/content/check.mjs` adds what a schema can't express: hashes, canonical paths, references between files, consent and allowance rules, and immutability against an earlier index.

Every item has exactly one path, derived from its type and ID, and IDs use the form `{name}-v{n}` (with `.{locale}` for translated items). The 00:00 UTC rule applies to new releases and is checked by the CMS. Releases from before the CMS don't follow it, so the contract itself doesn't require it.

### 6.1 `index.json`

```json
{
  "schemaVersion": 1,
  "publishId": "2027-01-14T09-12-44-120Z-7f3c",
  "publishedAt": "2027-01-14T09:12:44.120Z",
  "current": { "site-settings": "site-v12" },
  "items": [
    { "type": "legal-document", "id": "privacy-v3.en", "path": "legal/documents/privacy-v3.en.json", "sha256": "…" },
    { "type": "eligibility-statement", "id": "eligibility-v2.en", "path": "legal/eligibility/eligibility-v2.en.json", "sha256": "…" },
    { "type": "consent-statement", "id": "consent-v2.en", "path": "legal/consent/consent-v2.en.json", "sha256": "…" },
    { "type": "legal-release", "id": "beta-v2", "path": "legal/releases/beta-v2.json", "sha256": "…" },
    { "type": "plan-catalog", "id": "catalog-2027-02", "path": "plans/catalogs/catalog-2027-02.json", "sha256": "…" },
    { "type": "allowance-policy", "id": "allowances-2027-02", "path": "plans/allowances/allowances-2027-02.json", "sha256": "…" },
    { "type": "site-settings", "id": "site-v12", "path": "site/site-v12.json", "sha256": "…" }
  ]
}
```

The index lists **every** version ever published, not just the current ones. Paths are relative to `/content/v1/`. Caching through `_headers`: `index.json` uses `Cache-Control: no-cache`, and every other file under `/content/v1/` is `immutable`.

### 6.2 Legal

```json
{ "schemaVersion": 1, "type": "legal-document", "kind": "privacy", "version": "privacy-v3", "locale": "en",
  "title": "Privacy Policy",
  "changeNote": [ { "text": "Explains which usage records are kept after an account is deleted." } ],
  "sections": [
    { "title": "1. Who we are", "anchor": "who-we-are", "blocks": [
      { "type": "paragraph", "content": [
        { "text": "Reloom is operated by Nieuwe Bladzijde. Write to " },
        { "text": "privacy@reloomapp.com", "href": "mailto:privacy@reloomapp.com" },
        { "text": " about your " }, { "text": "personal data", "marks": ["strong"] }, { "text": "." } ] },
      { "type": "list", "items": [ [ { "text": "…" } ], [ { "text": "…" } ] ] } ] } ] }
```

```json
{ "schemaVersion": 1, "type": "eligibility-statement", "version": "eligibility-v2", "locale": "en",
  "content": [ { "text": "I am at least 18 years old and legally able to agree to the " },
               { "text": "Terms of Service", "href": "https://reloomapp.com/terms" }, { "text": "." } ] }
```

```json
{ "schemaVersion": 1, "type": "consent-statement", "version": "consent-v2", "locale": "en", "content": [ { "text": "…" } ] }
```

```json
{ "schemaVersion": 1, "type": "legal-release", "bundleId": "beta-v2",
  "effectiveAt": "2027-02-01T00:00:00.000Z", "publishedAt": "2027-01-14T09:12:44.120Z",
  "locales": ["en"],
  "documents": { "terms": "terms-v2", "privacy": "privacy-v3", "acceptable-use": "acceptable-use-v2", "refunds": "refunds-v2" },
  "eligibilityVersion": "eligibility-v2", "consentStatementVersion": "consent-v2",
  "consentVersion": 3, "shortNotice": false }
```

How this maps to the app today:

- `kind`, `version`, `title` and `sections` are the same as the app's `PolicyDocument`. A section may also have an `anchor`, so links such as `/privacy#waitlist` can point to it. Blocks change in one way: plain `text` strings become inline `content` (section 6.5).
- `changeNote` replaces `src/content/policy-changes.ts`. It says in plain words what this version changed from the version before it, and it's translated like the rest of the document. It's required on every version after the first of its kind (the checker rejects a later version without one), and it's never edited after publishing, like the rest of the document. See "Change notes" below.
- Consent statements replace `src/content/consent-statements.ts`. A release now names its checkbox wording directly, instead of the app choosing it from `consentVersion`.
- `consentVersion` is the same as today. The editor ticks **Material change**, and the CMS sets the number to the previous release's value + 1. Changing the eligibility statement counts as material.
- A release points at versions such as `privacy-v3`, which don't depend on language. Each language in `locales` must have a published translation of every version the release points at (section 6.6).
- `shortNotice` is `true` when the editor confirmed a material release with less than the usual notice (section 8). It's there for the record, and app admins can see it.

**Change notes.** People see what changed in three places, all from the same `changeNote`:

- **The app, when a release needs accepting** (`/accept`, "We've updated our policies"). For each document whose version differs from the one the person accepted, it lists the notes of every version after that one, up to the new one, oldest first. Today the app shows only the newest version's note, so someone who skipped a version would miss what it changed.
- **The app, before a release takes effect** (Account's announcement of upcoming policies). The same list, so people can read what's coming before they have to accept it.
- **The site.** Each version's page shows "What changed since version N" when version N is also on the site. The first published version of a kind shows no note, even if it has one: its note describes a version the site never published.

A change that isn't material (section 8) still has a note, because the site shows it, but the app doesn't ask anyone to accept it.

### 6.3 Plans

The shapes are the app's existing `CatalogRelease` and `PolicyRelease` (`src/core/subscriptions/README.md`), plus display fields for the pricing page:

```json
{ "schemaVersion": 1, "type": "plan-catalog", "version": "catalog-2027-02",
  "effectiveAt": "2027-02-01T00:00:00.000Z", "publishedAt": "…",
  "tiers": [
    { "id": "free", "rank": 0, "kind": "free", "offers": [],
      "display": { "en": { "name": "Free", "tagline": "…", "features": ["…"] } } },
    { "id": "plus", "rank": 1, "kind": "paid",
      "offers": [ { "id": "plus-monthly", "cadence": "monthly", "price": { "currency": "EUR", "minorUnits": 900 },
                  "mapping": { "provider": "…", "productId": "…", "priceId": "…" } } ],
      "display": { "en": { "name": "Plus", "tagline": "…", "features": ["…"] } } },
    { "id": "premium", "…": "…" } ] }
```

A catalog's prices and offers are the same in every language, so a catalog is one file. Its text for people sits in `display`, keyed by locale. The tier `name` moves into `display` because it's shown to people. Every published locale must be present.

```json
{ "schemaVersion": 1, "type": "allowance-policy", "version": "allowances-2027-02",
  "catalogVersion": "catalog-2027-02", "effectiveAt": "2027-02-01T00:00:00.000Z", "publishedAt": "…",
  "tiers": [ { "tierId": "free", "limits": { "debrief": 30, "empathy": 60, "text_to_speech": 60, "transcription": 3600000 } }, "…" ] }
```

The app's current rules for these carry over unchanged: three ordered tiers, limits that strictly increase from tier to tier, and pinned commitments. The CMS checks the same rules at **Publish to site**.

The payment provider's **secrets** never go into the CMS. Only public price IDs do.

### 6.4 Site settings and marketing content

`site-settings` holds the operator name, the support and privacy email addresses, and similar shared details. These are the same in every language. The app uses them in its footer, emails and policies, which replaces the manual "change them together" rule.

Marketing copy (the homepage sections from the redesign, the FAQ, audience cards) is exported to `content/site/{locale}/…`. Only the site build reads it, so it isn't part of the app contract.

### 6.5 Inline text

Every field that may carry formatting (paragraphs, list items, change notes, eligibility and consent statements) is an array of spans:

```json
[ { "text": "plain " },
  { "text": "bold", "marks": ["strong"] },
  { "text": "bold italic", "marks": ["strong", "em"] },
  { "text": "a link", "href": "https://reloomapp.com/privacy#waitlist" } ]
```

- `marks` may contain only `strong` and `em`. `href` may use only `https:` or `mailto:`.
- Links to the site are always written out in full (`https://reloomapp.com/…`), because the app shows the same text on `my.reloomapp.com`. In the editor, the partner may write `/privacy#waitlist`, and the export completes the URL.
- Titles (document and section titles, tier names) are plain strings.
- Nothing else is allowed: no HTML, images, headings inside paragraphs or nested lists. The app and the site turn spans into elements themselves and never insert markup from the content.

### 6.6 Languages

- Everything shown to people carries a `locale` (BCP 47, for example `en`). For now `en` is the only locale allowed: the CMS, the build and the app all refuse others until one is added deliberately.
- Legal documents, eligibility statements and consent statements have one immutable file per version and locale. Their ID is `{version}.{locale}`, for example `privacy-v3.en`. Translating a version later adds a file and changes none.
- A release's `locales` lists the languages it's published in. Adding a language to an existing release means publishing a new release.
- The app records the locale of the text a person accepted, along with the version and hash.
- On the site, English stays at the root (`/privacy`). Other languages would go under a prefix (`/nl/privacy`).

### 6.7 Public pages

| URL | Shows |
| --- | --- |
| `/terms`, `/privacy`, `/acceptable-use`, `/refunds` | The version in force. When a newer version is coming, a notice links to it and gives its effective date. |
| `/privacy/v3` and so on | A specific version, current or not. Built from the version ID, which the CMS always gives the form `{kind}-v{n}`. Shows its change note (section 6.2). |

**The waitlist is covered by the Privacy Policy.** There is no separate waitlist notice. The next privacy version adds a section on the website and the waitlist, with the anchor `#waitlist`. The waitlist form and the Brevo confirmation email link to `https://reloomapp.com/privacy#waitlist`. The sentence in today's policy saying the waitlist "has its own privacy notice" goes.

On the app, `/terms`, `/privacy`, `/acceptable-use` and `/refunds` redirect to the same path on `reloomapp.com` (section 9.2).

## 7. CMS

### 7.1 Platform and hosting

- Orchard Core 3.0 on .NET 10, in a separate repository (`Reloom.Cms`), deployed as its own container on the app host, using SQLite. The image is built from our own project, as Orchard's own `Dockerfile` does, because the stock image can't carry our module. Orchard supports only its latest version, so upgrades follow each release.
- The two repositories share nothing but the contract: the CMS reaches the site only by committing `content/` through GitHub. Its tests read a local checkout of `Reloom.Site` for the schemas and the published files.
- The setup recipe turns off Audit Trail trimming (it deletes events after 10 days by default) and records every Reloom content type.
- `cms.reloomapp.com` sits behind Cloudflare Access, so it isn't reachable without signing in through Access. Only the editor and the developer have access.
- Backups run through the existing `deploy/backup.sh` routine.
- Git also holds every published version, so if the CMS database is lost, published content can be rebuilt from `content/`: the same recipe as the first import (section 11), which locks everything it imports with the bytes from git.

### 7.2 Content model

| Content type | Fields | Versioned and locked |
| --- | --- | --- |
| Legal document | kind, version (assigned automatically, e.g. `privacy-v4`), and per locale: title, body, change note (required on every version after the first) | Yes, per locale |
| Eligibility statement | version, and per locale: text | Yes, per locale |
| Consent statement | version, and per locale: text | Yes, per locale |
| Legal release | bundle ID, locales, a picker for each document kind (locked or same-publish versions only), eligibility, consent statement, Material change, effective date | Yes |
| Plan catalog | version, effective date, 3 tiers (rank, kind, offers, and per locale: name, tagline, features) | Yes |
| Allowance policy | version, catalog, effective date, limits per tier | Yes |
| Site settings | operator, contact addresses, … | One item, always editable. A publish that changes it exports the next `site-vN`; one that doesn't keeps the current version |
| Marketing pages and FAQ | sections that follow the redesign | No |

The content types, their fields, the roles and the editor settings are defined in a recipe (JSON), not in C#.

**Editing policy text.** The body is a Markdown field, using Orchard's Markdown editor with its toolbar trimmed to what section 6.5 allows: `##` headings for sections (optionally with an anchor, as in `## The waitlist {#waitlist}`), paragraphs, bullet lists, `**bold**`, `*italic*`, and links to `https:`, `mailto:` or site paths such as `/privacy#waitlist`. Anything else is rejected by **Publish to site**. The export turns the Markdown into `sections`, `blocks` and spans. That's easier for the editor than nested form fields. The other text fields (statements, change notes) use the same restricted Markdown without headings or lists.

- **Section numbers come from the export.** The editor writes `## Who we are`, and the export writes `"1. Who we are"`, counting only titled sections. Text before the first heading becomes a section with an empty title and no number.
- **Bare addresses stay text.** Orchard's Markdown setting is `nohtml+attributes`: anchors work, and an email address or domain in a sentence isn't turned into a link. A link is always written as one, such as `[Privacy Policy](/privacy)`.
- **Line breaks inside a paragraph are spaces.** Each paragraph and list item becomes spans with no break in them.

**Languages.** Only `en` is allowed for now, so items have no language of their own in Orchard and the export writes `"locale": "en"`. Orchard's localization part is added when a second language is, along with a migration of the existing items.

**New version.** Orchard's **Clone** on any locked item copies it into a new item, saved as a draft with the next version ID. That's the only way to change published text. Each Reloom version is its own Orchard item, so Orchard's version history covers the edits to one version, and the version chain is in the version IDs.

### 7.3 Custom module (`Reloom.Content`)

Orchard is extended in C#. One module holds the Reloom-specific rules, each through one of Orchard's standard extension points. Everything else is Orchard's own features and the recipe.

- **Locking.** Orchard has no lock of its own. The list of locked items is a separate Orchard document, holding each item's ID, path, hash and exported bytes. It isn't stored on the items, because Clone and import would copy it. Four hooks enforce it:
  - an action filter refuses the content admin's actions on a locked item before they run, except viewing and cloning it, because Orchard's Edit creates a draft before it checks permission;
  - an authorization handler refuses edit, publish, unpublish and delete for a locked item in the admin, which also hides those buttons;
  - a content handler cancels publishing, unpublishing and removing it from any other path;
  - a validation handler refuses imports and API writes that would change it.
- **Version IDs.** A clone handler gives the copy the next version ID and clears anything that belongs to the original.
- **Checks.** The Markdown restrictions (section 6.5), references and effective-date rules, the same rules the app applies, run when the editor clicks **Publish to site**, before anything is exported.
- **Publish to site and Publish to staging.** An admin page and the `PublishSite` permission, plus the export, the single commit through the GitHub API, and the result shown to the editor. Orchard's deployment plans aren't used: they can't run a step after an export succeeds.
- **Import.** No module code. The existing files are turned into an Orchard recipe by a script in `Reloom.Cms`, and the recipe is imported through Orchard's admin (section 11). The same recipe restores from `content/` in git, into an empty CMS: importing it over locked items is refused. The script turns spans back into Markdown, and a test checks that exporting the result gives the original bytes.

## 8. Effective-date rules

- `effectiveAt` must be 00:00 UTC and later than the time of publishing.
- **Notice for material legal releases: 14 days, as a soft limit.** If a material release takes effect less than 14 days after publishing, the CMS warns the editor, who must confirm to go ahead. The release then carries `shortNotice: true`, and the CMS audit trail records who confirmed it. This matches the beta Terms ("reasonable notice where we can") and still allows urgent changes. The 14 days is a CMS setting.
- **Change from the app's current rule.** Today the app rejects a bundle as "backdated" if its effective date has passed by the time the app reads it. With notifications, a release could be read late. In the new design the app rejects a release only if `effectiveAt < publishedAt`. A release read late takes effect immediately, and the app logs a warning.

## 9. App changes (Reloom app)

### 9.1 New

- `src/core/content-sync/` holds the pure logic: reading and checking the index and items, hash checks, comparing against stored items, ordering. It's pure and tested like `src/core/subscriptions`.
- `src/lib/server/content-sync/` holds the server side: fetching, storing in one transaction, and the startup sync.
- `POST /api/content/notify` checks the HMAC and timestamp, then starts a sync.
- Rendering for inline spans (section 6.5) in the consent form and anywhere else policy text appears, building elements from spans without inserting markup.
- Consent records also store the locale and the hashes of the texts accepted.
- "What changed" on `/accept` and in Account's announcement of upcoming policies lists the change notes of every version since the one the person accepted (section 6.2).
- Tables for legal documents, eligibility statements, consent statements and site settings, with the locale, text, hash, publish ID and time read, plus a sync log. They're append-only and enforced by triggers, like the existing published-configuration tables. Legal releases and plan catalogs keep using their existing tables, with a hash column added.
- `/admin/content` is read-only for every admin tier. It shows:
  - the releases, catalogs and policies in force, and the upcoming ones;
  - the last sync, its result and any rejection;
  - the site's current `index.json` hash next to the app's;
  - a **Sync now** button, guarded by a capability.
- New environment variables: `CONTENT_BASE_URL`, `CONTENT_NOTIFY_HMAC_SECRET`, and for staging only, `CONTENT_ALLOW_REPLACE` and the Access service token variables.

### 9.2 Removed or changed

- `src/content/*` policy texts, `policy-catalog.ts`, `policy-changes.ts` and `consent-statements.ts` are removed. The app reads them from its database.
- `npm run legal:import` and `npm run subscriptions:import` are removed, along with their example files and docs. The sync is the only way content gets in. Their checks move into `content-sync`.
- `/terms`, `/privacy`, `/acceptable-use` and `/refunds` redirect (`308`) to the same path on `reloomapp.com`, for example `/privacy` to `https://reloomapp.com/privacy`. `/accept` and the consent form show text from the database. The pre-release `/privacy` and `?draft=` views are removed, because drafts now live in the CMS.
- `docs/beta-policy-texts.md` and the test that compares it with code are removed. The approved text is what's in the CMS and git.
- If no content has been read yet, the app behaves as it does today when unconfigured: it fails closed with 503.

### 9.3 `AGENTS.md` and docs

Replace:

- "Configuration is published explicitly, never at boot…" → "Legal and plan content comes only from the content sync (`docs/architecture/content-sync.md`). Enforcement configuration is still imported."
- "Document text is versioned in `src/content`" → points to the content sync.
- The MVP scope freeze covers subscription and configuration machinery, so this work needs an explicit exception there.

Add `docs/architecture/content-sync.md` as the app-side contract, and link it from here.

## 10. Security

| Secret | Held by | Used for |
| --- | --- | --- |
| GitHub fine-grained token (contents: write, `Reloom.Site` only) | CMS | Committing snapshots |
| Deploy hook URLs | Cron Worker | Daily rebuild |
| `CONTENT_NOTIFY_HMAC_SECRET` | Workers Builds (build variable) and the app | Notifications |
| Cloudflare Access service token | Staging app | Reading the staging site |

None of these gives access to app data or user data. The content contract contains no personal data.

What protects the content:

- Locking in the CMS.
- The build's comparison against the live index.
- The app pinning each version's hash the first time it reads it.
- Each publish replacing the whole `content/` folder, so a hand edit there is overwritten at the next publish. No branch rules on `main` are needed, so code changes can still be pushed directly.

Signing content files (for example with Ed25519, checked by the app) would also protect against someone tampering through the Cloudflare or GitHub accounts. It's deferred, and the contract leaves room to add a `signature` field to `index.json` later.

## 11. Migration

1. **Site on Astro.** Rebuild the site in Astro following the redesign, reading the `content/` layout. Seed `content/` with a one-off script that exports the Reloom app's current `src/content` texts and the live legal and plan configuration into the contract format. Deploy commands as in section 4.3.
2. **CMS.** Set up Orchard with the content model and the `Reloom.Content` module. Import the seed snapshot as a recipe, lock every version already published with its current bytes, and check that exporting the imported Markdown produces **byte-identical** files. Until then the site is live but doesn't publish `/content/v1` (`content({ publish: false })` in `astro.config.mjs`), so nothing is locked in a shape the CMS can't reproduce. Publishing is switched on after this check, with a `content/v1` exported by the CMS, so the live `index.json` carries a CMS publish ID instead of the seed's.
3. **App sync in shadow mode.** Ship `content-sync` and `/admin/content`, keeping the old code path. The sync stores content and compares it with the code catalog and the database, reporting differences only. Existing consent records keep their version IDs, and the first sync records the hash for each version.
4. **Cutover.** Switch the app to read from the synced tables, remove `src/content`, the imports and the legal pages, add the redirects, and update `AGENTS.md`.
5. **Scheduler and staging.** Add the Cron Worker, the staging branch, site and app.
6. **Handover.** Write a short guide for the editor (how to edit, publish, and clone a version to make the next one), and give them the `PublishSite` permission.

## 12. Out of scope: enforcement configuration

The per-plan abuse thresholds (`enforcement:import`) are configuration too. But everything under `/content/v1` is public, and publishing abuse thresholds would help people get around them. They stay in the app for now. If they need a non-technical editor later, the options are an edit screen in the app's admin, or a private channel from the CMS. That needs its own design.

## 13. Decisions

| Topic | Decision | Where |
| --- | --- | --- |
| Legal page URLs | Top-level: `/privacy` for the current version, `/privacy/v3` for a specific one | 6.7 |
| Waitlist privacy notice | Merged into the Privacy Policy, at `/privacy#waitlist` | 6.7 |
| Formatting | Paragraphs and lists, plus links (`https:`, `mailto:`), bold and italic | 6.5 |
| Notice for material releases | 14 days, soft: the editor can confirm a shorter period, and the release records it | 8 |
| Languages | A `locale` on everything from the start; only `en` allowed for now | 6.6 |
| Hand edits to `content/` | Each publish overwrites the whole folder; no branch rules | 4.2, 10 |
| CMS code | Orchard's own features and a recipe wherever they fit; module code only where the contract needs it, through standard extension points | 7.3 |
| Ready to publish | Orchard's **Publish** marks an item ready; **Publish to site** exports the Orchard-published versions | 4.1 |
| Published bytes | Stored when an item is locked and re-exported as they are, never rendered again | 4.2 |
| Section numbers | Added by the export, not typed by the editor | 7.2 |
| Site settings versions | A new version only when a publish changes them | 6, 7.2 |

Follow-ups, also decided:

- **The merged privacy version is not a material change.** The policy for the app doesn't change, so users aren't asked to accept again.
- **The current waitlist notice isn't archived as a page.** It stays in git history.
- **Which language prevails** if translations differ is left until a second language is added.
- **The published history starts at `beta-2`.** Releases with example or placeholder texts, and `beta-1`, which only staging ever had, aren't published. Nothing with placeholders or sample values goes into `/content/v1`, because whatever is published stays there.
- **Plans aren't published yet.** Tiers and prices aren't settled; the first catalog and allowance policy are published when they are.
- **Change notes** are shown in the app and on the site, and are required on every version after the first (section 6.2).

## 14. Open questions

None at the moment.
