// Shared rules for the /content/v1 contract (docs/content-platform-design.md, section 6).
// The JSON Schemas in contract/v1 cover each file's shape; checkSnapshot adds what a schema can't:
// hashes, canonical paths, references between files, ordering rules and immutability against an earlier index.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

export const SCHEMA_DIR = fileURLToPath(new URL("../../contract/v1/", import.meta.url));
export const ENABLED_LOCALES = ["en"];
export const SITE_ORIGIN = "https://reloomapp.com";

const TYPES = ["legal-document", "eligibility-statement", "consent-statement", "legal-release",
  "plan-catalog", "allowance-policy", "site-settings"];
const LOCALIZED = new Set(["legal-document", "eligibility-statement", "consent-statement"]);
const FOLDERS = {
  "legal-document": "legal/documents", "eligibility-statement": "legal/eligibility",
  "consent-statement": "legal/consent", "legal-release": "legal/releases",
  "plan-catalog": "plans/catalogs", "allowance-policy": "plans/allowances", "site-settings": "site",
};
const LIMIT_KEYS = ["debrief", "empathy", "text_to_speech", "transcription"];

/** The bytes every contract file is written as. Files are copied verbatim afterwards, never re-serialised. */
export function serialize(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The ID an item has in index.json. */
export function itemId(item) {
  if (LOCALIZED.has(item.type)) return `${item.version}.${item.locale}`;
  return item.type === "legal-release" ? item.bundleId : item.version;
}

/** The only path an item may have, relative to /content/v1/. */
export function itemPath(type, id) {
  return `${FOLDERS[type]}/${id}.json`;
}

export async function loadValidators() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv, ["email"]);
  const files = (await readdir(SCHEMA_DIR)).filter((name) => name.endsWith(".schema.json"));
  for (const name of files) ajv.addSchema(JSON.parse(await readFile(path.join(SCHEMA_DIR, name), "utf8")));
  const get = (name) => ajv.getSchema(`https://reloomapp.com/content/v1/schema/${name}.schema.json`);
  return { index: get("index"), ...Object.fromEntries(TYPES.map((type) => [type, get(type)])) };
}

function schemaErrors(label, validate, value) {
  if (validate(value)) return [];
  return validate.errors.map((error) => `${label}: ${error.instancePath || "/"} ${error.message}`);
}

async function listJsonFiles(dir, prefix = "") {
  const entries = await readdir(path.join(dir, prefix), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await listJsonFiles(dir, relative));
    else files.push(relative);
  }
  return files;
}

/**
 * Checks a snapshot folder (the contents of /content/v1). Returns a list of problems; empty means valid.
 * previousIndex, when given, is an earlier index.json: every item in it must still be present with the same hash.
 */
/** The number in a version ID such as `privacy-v3`. */
const versionNumber = (item) => Number(item.version.slice(item.version.lastIndexOf("-v") + 2));

export async function checkSnapshot(dir, { previousIndex } = {}) {
  const validators = await loadValidators();
  const errors = [];
  const indexBytes = await readFile(path.join(dir, "index.json")).catch(() => null);
  if (!indexBytes) return ["index.json is missing"];
  const index = JSON.parse(indexBytes.toString("utf8"));
  errors.push(...schemaErrors("index.json", validators.index, index));
  if (errors.length) return errors;

  // Each listed file: canonical path, hash, schema, and an ID that matches its content.
  const items = new Map();
  for (const entry of index.items) {
    const key = `${entry.type}:${entry.id}`;
    if (items.has(key)) { errors.push(`index.json lists ${key} twice`); continue; }
    if (entry.path !== itemPath(entry.type, entry.id)) errors.push(`${key}: path must be ${itemPath(entry.type, entry.id)}`);
    const bytes = await readFile(path.join(dir, entry.path)).catch(() => null);
    if (!bytes) { errors.push(`${key}: ${entry.path} is missing`); continue; }
    if (sha256(bytes) !== entry.sha256) errors.push(`${key}: sha256 doesn't match ${entry.path}`);
    let value;
    try { value = JSON.parse(bytes.toString("utf8")); } catch { errors.push(`${key}: ${entry.path} isn't JSON`); continue; }
    const problems = schemaErrors(entry.path, validators[entry.type], value);
    errors.push(...problems);
    if (problems.length) continue;
    if (value.type !== entry.type) errors.push(`${key}: file has type ${value.type}`);
    if (itemId(value) !== entry.id) errors.push(`${key}: file's ID is ${itemId(value)}`);
    items.set(key, value);
  }

  // No files beside the ones listed.
  const listed = new Set(index.items.map((entry) => entry.path));
  for (const file of await listJsonFiles(dir)) {
    if (file !== "index.json" && !listed.has(file)) errors.push(`${file} isn't listed in index.json`);
  }

  const ofType = (type) => [...items.values()].filter((item) => item.type === type);
  const has = (type, id) => items.has(`${type}:${id}`);

  for (const doc of ofType("legal-document")) {
    if (!doc.version.startsWith(`${doc.kind}-v`)) errors.push(`${itemId(doc)}: version must start with ${doc.kind}-v`);
    const anchors = doc.sections.map((section) => section.anchor).filter(Boolean);
    if (new Set(anchors).size !== anchors.length) errors.push(`${itemId(doc)}: section anchors must be unique`);
    // A later version says what changed from the one before, in plain words ("What changed" in the app and on the site).
    const earlier = ofType("legal-document").some((other) => other.kind === doc.kind && other.locale === doc.locale
      && versionNumber(other) < versionNumber(doc));
    if (earlier && !doc.changeNote?.length) errors.push(`${itemId(doc)}: needs a changeNote, because an earlier ${doc.kind} version is published`);
  }

  // Releases: every referenced text exists in every locale; consent rules over time.
  const releases = ofType("legal-release").sort((a, b) => a.effectiveAt.localeCompare(b.effectiveAt));
  let previous;
  for (const release of releases) {
    const label = `release ${release.bundleId}`;
    if (release.effectiveAt < release.publishedAt) errors.push(`${label}: effectiveAt is before publishedAt`);
    for (const locale of release.locales) {
      for (const version of Object.values(release.documents)) {
        if (!has("legal-document", `${version}.${locale}`)) errors.push(`${label}: ${version}.${locale} isn't published`);
      }
      if (!has("eligibility-statement", `${release.eligibilityVersion}.${locale}`)) errors.push(`${label}: ${release.eligibilityVersion}.${locale} isn't published`);
      if (!has("consent-statement", `${release.consentStatementVersion}.${locale}`)) errors.push(`${label}: ${release.consentStatementVersion}.${locale} isn't published`);
    }
    if (previous) {
      if (release.effectiveAt === previous.effectiveAt) errors.push(`${label}: same effectiveAt as ${previous.bundleId}`);
      if (release.consentVersion < previous.consentVersion) errors.push(`${label}: consentVersion is lower than ${previous.bundleId}'s`);
      const changed = release.eligibilityVersion !== previous.eligibilityVersion
        || release.consentStatementVersion !== previous.consentStatementVersion;
      if (changed && release.consentVersion === previous.consentVersion) {
        errors.push(`${label}: changing the eligibility or consent statement is material, so consentVersion must increase`);
      }
    }
    previous = release;
  }

  // Plans: the app's catalog and allowance rules.
  for (const catalog of ofType("plan-catalog")) {
    const label = `catalog ${catalog.version}`;
    if (catalog.effectiveAt < catalog.publishedAt) errors.push(`${label}: effectiveAt is before publishedAt`);
    const tierIds = catalog.tiers.map((tier) => tier.id);
    if (new Set(tierIds).size !== tierIds.length) errors.push(`${label}: tier IDs must be unique`);
    const offers = catalog.tiers.flatMap((tier) => tier.offers);
    if (new Set(offers.map((offer) => offer.id)).size !== offers.length) errors.push(`${label}: offer IDs must be unique`);
    const mappings = offers.map((offer) => JSON.stringify([offer.mapping.provider, offer.mapping.productId, offer.mapping.priceId]));
    if (new Set(mappings).size !== mappings.length) errors.push(`${label}: provider mappings must be unique`);
    for (const tier of catalog.tiers) {
      for (const locale of ENABLED_LOCALES) if (!tier.display[locale]) errors.push(`${label}: tier ${tier.id} has no ${locale} display text`);
    }
  }
  for (const policy of ofType("allowance-policy")) {
    const label = `allowance policy ${policy.version}`;
    if (policy.effectiveAt < policy.publishedAt) errors.push(`${label}: effectiveAt is before publishedAt`);
    const catalog = items.get(`plan-catalog:${policy.catalogVersion}`);
    if (!catalog) { errors.push(`${label}: catalog ${policy.catalogVersion} isn't published`); continue; }
    const expected = catalog.tiers.map((tier) => tier.id).join(",");
    if (policy.tiers.map((tier) => tier.tierId).join(",") !== expected) errors.push(`${label}: tiers must be ${expected}, in that order`);
    for (let i = 1; i < policy.tiers.length; i += 1) {
      for (const key of LIMIT_KEYS) {
        if (policy.tiers[i].limits[key] <= policy.tiers[i - 1].limits[key]) errors.push(`${label}: ${key} must increase from ${policy.tiers[i - 1].tierId} to ${policy.tiers[i].tierId}`);
      }
    }
  }

  if (!has("site-settings", index.current["site-settings"])) errors.push(`current site-settings ${index.current["site-settings"]} isn't published`);

  // Immutability: nothing published before may disappear or change.
  if (previousIndex) {
    const now = new Map(index.items.map((entry) => [`${entry.type}:${entry.id}`, entry.sha256]));
    for (const entry of previousIndex.items) {
      const key = `${entry.type}:${entry.id}`;
      if (!now.has(key)) errors.push(`${key} was published before and is missing now`);
      else if (now.get(key) !== entry.sha256) errors.push(`${key} was published before and has changed`);
    }
  }

  return errors;
}
