// One-off: exports the Reloom app's current legal texts and configuration into the /content/v1 format, so the
// site and the CMS can start from exactly what's published today (docs/content-platform-design.md, section 11).
//
//   node scripts/content/seed.mjs --app ../Afterglow --legal <legal.json> [--subscriptions <subscriptions.json>]
//        [--out content/v1] [--operator "Nieuwe Bladzijde"] [--support support@reloomapp.com]
//        [--privacy privacy@reloomapp.com] [--force]
//
// --legal and --subscriptions are the files given to `npm run legal:import` and `npm run subscriptions:import` on the
// server. Without --subscriptions no plans are exported. Only documents and statements that a release references are
// exported; the rest are listed as drafts to recreate in the CMS.
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { checkSnapshot, itemId, itemPath, serialize, sha256, SITE_ORIGIN } from "./lib.mjs";

const { values } = parseArgs({
  options: {
    app: { type: "string" },
    legal: { type: "string" },
    subscriptions: { type: "string" },
    out: { type: "string", default: "content/v1" },
    operator: { type: "string", default: "Nieuwe Bladzijde" },
    support: { type: "string", default: "support@reloomapp.com" },
    privacy: { type: "string", default: "privacy@reloomapp.com" },
    force: { type: "boolean", default: false },
  },
});
if (!values.app || !values.legal) {
  console.error("Usage: node scripts/content/seed.mjs --app <app repo> --legal <legal.json> [--subscriptions <subscriptions.json>] [--out content/v1] [--force]");
  process.exit(2);
}

const LOCALE = "en";
const appModule = (relative) => import(pathToFileURL(path.resolve(values.app, relative)).href);
const { policyDocuments, eligibilityStatements } = await appModule("src/content/policy-catalog.ts");
const { policyChangeNotes } = await appModule("src/content/policy-changes.ts");
const { privacyConsentStatement } = await appModule("src/content/consent-statements.ts");
const legal = JSON.parse(readFileSync(values.legal, "utf8"));
const subscriptions = values.subscriptions ? JSON.parse(readFileSync(values.subscriptions, "utf8")) : {};

// The app's texts are hard-wrapped template literals; the app renders them with normal white space, so a line break
// is a space. Existing versions are exported as plain text: no links or emphasis are added to what people accepted.
const plain = (text) => [{ text: text.replace(/\s*\n\s*/g, " ").trim() }];

// The app picks the checkbox wording from consentVersion: 1 is the plain acknowledgement, 2 and later the explicit
// consent (src/content/consent-statements.ts). Each wording becomes a consent statement version.
const consentStatementFor = (consentVersion) => (consentVersion >= 2 ? "consent-v2" : "consent-v1");
const consentContent = (consentVersion) => {
  const { lead, trail } = privacyConsentStatement(consentVersion);
  return [{ text: `${lead} ` }, { text: "Privacy Policy", href: `${SITE_ORIGIN}/privacy` }, { text: trail }];
};

const files = [];
const add = (value) => files.push(value);

const releases = legal.releases.map((release) => ({
  schemaVersion: 1,
  type: "legal-release",
  bundleId: release.bundleId,
  effectiveAt: release.effectiveAt,
  publishedAt: release.effectiveAt, // Not recorded for earlier releases; effectiveAt is the latest it can have been.
  locales: [LOCALE],
  documents: {
    terms: release.termsVersion,
    privacy: release.privacyVersion,
    "acceptable-use": release.acceptableUseVersion,
    refunds: release.refundVersion,
  },
  eligibilityVersion: release.eligibilityVersion,
  consentStatementVersion: consentStatementFor(release.consentVersion),
  consentVersion: release.consentVersion,
  shortNotice: false,
}));

const documentVersions = new Set(releases.flatMap((release) => Object.values(release.documents)));
for (const version of [...documentVersions].sort()) {
  const doc = policyDocuments[version];
  if (!doc) throw new Error(`A release references ${version}, which isn't in the app's policy catalog`);
  add({
    schemaVersion: 1,
    type: "legal-document",
    kind: doc.kind,
    version: doc.version,
    locale: LOCALE,
    title: doc.title,
    ...(policyChangeNotes[version] ? { changeNote: plain(policyChangeNotes[version]) } : {}),
    sections: doc.sections.map((section) => ({
      title: section.title,
      blocks: section.blocks.map((block) => (block.type === "paragraph"
        ? { type: "paragraph", content: plain(block.text) }
        : { type: "list", items: block.items.map(plain) })),
    })),
  });
}

for (const version of [...new Set(releases.map((release) => release.eligibilityVersion))].sort()) {
  const statement = eligibilityStatements[version];
  if (!statement) throw new Error(`A release references ${version}, which isn't in the app's policy catalog`);
  add({ schemaVersion: 1, type: "eligibility-statement", version, locale: LOCALE, content: plain(statement.text) });
}

const consentByStatement = new Map(legal.releases.map((release) => [consentStatementFor(release.consentVersion), release.consentVersion]));
for (const [version, consentVersion] of [...consentByStatement].sort()) {
  add({ schemaVersion: 1, type: "consent-statement", version, locale: LOCALE, content: consentContent(consentVersion) });
}

releases.forEach(add);

for (const catalog of subscriptions.catalogs ?? []) {
  add({
    schemaVersion: 1,
    type: "plan-catalog",
    version: catalog.version,
    effectiveAt: catalog.effectiveAt,
    publishedAt: catalog.effectiveAt,
    tiers: catalog.tiers.map((tier) => ({
      id: tier.id, rank: tier.rank, kind: tier.kind, offers: tier.offers, display: { [LOCALE]: { name: tier.name } },
    })),
  });
}
for (const policy of subscriptions.policies ?? []) {
  add({
    schemaVersion: 1,
    type: "allowance-policy",
    version: policy.version,
    catalogVersion: policy.catalogVersion,
    effectiveAt: policy.effectiveAt,
    publishedAt: policy.effectiveAt,
    tiers: policy.tiers,
  });
}

const publishedAt = new Date().toISOString();
add({
  schemaVersion: 1,
  type: "site-settings",
  version: "site-v1",
  publishedAt,
  operator: { name: values.operator },
  contacts: { support: values.support, privacy: values.privacy },
});

// Write the snapshot into an empty folder.
const out = path.resolve(values.out);
const existing = await readdir(out).catch(() => []);
if (existing.length && !values.force) {
  console.error(`${values.out} isn't empty; pass --force to replace it`);
  process.exit(1);
}
await rm(out, { recursive: true, force: true });

const items = [];
for (const value of files) {
  const id = itemId(value);
  const relative = itemPath(value.type, id);
  const bytes = Buffer.from(serialize(value), "utf8");
  await mkdir(path.dirname(path.join(out, relative)), { recursive: true });
  await writeFile(path.join(out, relative), bytes);
  items.push({ type: value.type, id, path: relative, sha256: sha256(bytes) });
}
items.sort((a, b) => a.path.localeCompare(b.path));
const index = {
  schemaVersion: 1,
  publishId: `seed-${publishedAt.replace(/[:.]/g, "-")}`,
  publishedAt,
  current: { "site-settings": "site-v1" },
  items,
};
await writeFile(path.join(out, "index.json"), serialize(index));

const errors = await checkSnapshot(out);
if (errors.length) {
  for (const error of errors) console.error(`✗ ${error}`);
  process.exit(1);
}

const referencedEligibility = new Set(releases.map((release) => release.eligibilityVersion));
const drafts = [
  ...Object.keys(policyDocuments).filter((version) => !documentVersions.has(version)),
  ...Object.keys(eligibilityStatements).filter((version) => !referencedEligibility.has(version)),
];
console.log(`✓ Wrote ${items.length} items to ${values.out}`);
if (drafts.length) console.log(`Not referenced by any release (recreate as CMS drafts): ${drafts.sort().join(", ")}`);
