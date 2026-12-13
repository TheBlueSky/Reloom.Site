# Content contract

The `/content/v1` files are how the CMS, the site and the Reloom app share legal texts, plans and site settings. The design is in [`docs/content-platform-design.md`](../docs/content-platform-design.md), section 6.

| File | What it checks |
| --- | --- |
| `v1/common.schema.json` | Shared definitions: identifiers, instants, enabled locales, version patterns, inline spans |
| `v1/index.schema.json` | `index.json`: every item ever published, with its path and SHA-256 |
| `v1/legal-document.schema.json` | One legal document version in one locale |
| `v1/eligibility-statement.schema.json` | One eligibility statement version in one locale |
| `v1/consent-statement.schema.json` | One consent checkbox wording in one locale |
| `v1/legal-release.schema.json` | A release: the documents and statements in force from `effectiveAt` |
| `v1/plan-catalog.schema.json` | Tiers, offers and prices (the app's `CatalogRelease`, with names per locale) |
| `v1/allowance-policy.schema.json` | Monthly limits per tier (the app's `PolicyRelease`) |
| `v1/site-settings.schema.json` | Operator and contact details |

The schemas cover each file's shape. `scripts/content/lib.mjs` (`checkSnapshot`) checks the rest:

- each file's hash against the index;
- canonical paths, and no unlisted files;
- references, such as a release's texts existing in each of its locales;
- `consentVersion` never decreasing, and rising when the eligibility or consent statement changes;
- the app's catalog and allowance rules;
- with an earlier index, that nothing published before has changed or gone.

## Commands

```sh
npm test                                    # contract tests
npm run content:check -- --dir content/v1 [--previous https://reloomapp.com/content/v1/index.json]
npm run content:seed -- --app ../Afterglow --legal <legal.json> [--subscriptions <subscriptions.json>]
```

`content:seed` is a one-off export of the app's current texts, using the same `legal.json` and `subscriptions.json` files given to the app's import commands. It writes `content/v1` and checks it. Without `--subscriptions` it exports no plans. `examples/legal.example.json` is `beta-2`, the release in force on staging and the first one for production; the releases before it used example or superseded texts and aren't published.

## Rules for changes

- Files under `content/` are hashed byte for byte. `.gitattributes` stops git from converting their line endings. Write them only with `serialize()` from `lib.mjs`, and copy them verbatim afterwards.
- Enabling a locale means adding it to `common.schema.json#/$defs/locale` and `ENABLED_LOCALES` in `lib.mjs`.
- A change that older readers can't accept needs `/content/v2`. Never change the meaning of a v1 field.
