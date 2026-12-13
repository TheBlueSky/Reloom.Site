import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import { checkSnapshot, itemId, itemPath, serialize, sha256 } from "../scripts/content/lib.mjs";

const text = (value) => [{ text: value }];
const doc = (kind, version) => ({
  schemaVersion: 1, type: "legal-document", kind, version, locale: "en", title: `${kind} title`,
  sections: [{ title: "", blocks: [{ type: "paragraph", content: text("Body.") }, { type: "list", items: [text("One"), text("Two")] }] }],
});
const release = (bundleId, effectiveAt, overrides = {}) => ({
  schemaVersion: 1, type: "legal-release", bundleId, effectiveAt, publishedAt: "2027-01-01T00:00:00.000Z",
  locales: ["en"],
  documents: { terms: "terms-v1", privacy: "privacy-v1", "acceptable-use": "acceptable-use-v1", refunds: "refunds-v1" },
  eligibilityVersion: "eligibility-v1", consentStatementVersion: "consent-v1", consentVersion: 1, shortNotice: false,
  ...overrides,
});
const limits = (n) => ({ debrief: n, empathy: n, text_to_speech: n, transcription: n });

function baseItems() {
  return [
    doc("terms", "terms-v1"), doc("privacy", "privacy-v1"), doc("acceptable-use", "acceptable-use-v1"), doc("refunds", "refunds-v1"),
    { schemaVersion: 1, type: "eligibility-statement", version: "eligibility-v1", locale: "en", content: text("I am 18.") },
    { schemaVersion: 1, type: "consent-statement", version: "consent-v1", locale: "en",
      content: [{ text: "I accept the " }, { text: "Privacy Policy", href: "https://reloomapp.com/privacy" }, { text: "." }] },
    release("beta-1", "2027-02-01T00:00:00.000Z"),
    { schemaVersion: 1, type: "plan-catalog", version: "catalog-1", effectiveAt: "2027-02-01T00:00:00.000Z", publishedAt: "2027-01-01T00:00:00.000Z",
      tiers: [
        { id: "free", rank: 0, kind: "free", offers: [], display: { en: { name: "Free" } } },
        { id: "plus", rank: 1, kind: "paid", display: { en: { name: "Plus", tagline: "More", features: ["More debriefs"] } },
          offers: [{ id: "plus-monthly", cadence: "monthly", price: { currency: "EUR", minorUnits: 900 }, mapping: { provider: "p", productId: "a", priceId: "b" } }] },
        { id: "premium", rank: 2, kind: "paid", offers: [], display: { en: { name: "Premium" } } },
      ] },
    { schemaVersion: 1, type: "allowance-policy", version: "allowances-1", catalogVersion: "catalog-1",
      effectiveAt: "2027-02-01T00:00:00.000Z", publishedAt: "2027-01-01T00:00:00.000Z",
      tiers: [{ tierId: "free", limits: limits(1) }, { tierId: "plus", limits: limits(2) }, { tierId: "premium", limits: limits(3) }] },
    { schemaVersion: 1, type: "site-settings", version: "site-v1", publishedAt: "2027-01-01T00:00:00.000Z",
      operator: { name: "Nieuwe Bladzijde" }, contacts: { support: "support@reloomapp.com", privacy: "privacy@reloomapp.com" } },
  ];
}

const dirs = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

async function writeSnapshot(items, { editIndex } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "content-"));
  dirs.push(dir);
  const entries = [];
  for (const item of items) {
    const id = itemId(item);
    const relative = itemPath(item.type, id);
    const bytes = serialize(item);
    await mkdir(path.dirname(path.join(dir, relative)), { recursive: true });
    await writeFile(path.join(dir, relative), bytes);
    entries.push({ type: item.type, id, path: relative, sha256: sha256(Buffer.from(bytes)) });
  }
  const index = { schemaVersion: 1, publishId: "test", publishedAt: "2027-01-01T00:00:00.000Z", current: { "site-settings": "site-v1" }, items: entries };
  editIndex?.(index);
  await writeFile(path.join(dir, "index.json"), serialize(index));
  return { dir, index };
}

const replace = (items, type, id, change) => items.map((item) => (item.type === type && itemId(item) === id ? change(structuredClone(item)) : item));

test("a valid snapshot passes", async () => {
  const { dir } = await writeSnapshot(baseItems());
  assert.deepEqual(await checkSnapshot(dir), []);
});

test("a file edited after export fails its hash", async () => {
  const { dir } = await writeSnapshot(baseItems());
  const file = path.join(dir, "legal/documents/terms-v1.en.json");
  await writeFile(file, (await readFile(file, "utf8")).replace("Body.", "Changed."));
  assert.match((await checkSnapshot(dir)).join("\n"), /legal-document:terms-v1\.en: sha256 doesn't match/);
});

test("a published version that changed or disappeared is rejected", async () => {
  const before = await writeSnapshot(baseItems());
  const changed = replace(baseItems(), "legal-document", "privacy-v1.en", (item) => { item.title = "Different"; return item; })
    .filter((item) => !(item.type === "site-settings"));
  const { dir } = await writeSnapshot([...changed,
    { schemaVersion: 1, type: "site-settings", version: "site-v2", publishedAt: "2027-01-02T00:00:00.000Z",
      operator: { name: "X" }, contacts: { support: "a@b.co", privacy: "c@d.co" } }],
  { editIndex: (index) => { index.current["site-settings"] = "site-v2"; } });
  const errors = (await checkSnapshot(dir, { previousIndex: before.index })).join("\n");
  assert.match(errors, /legal-document:privacy-v1\.en was published before and has changed/);
  assert.match(errors, /site-settings:site-v1 was published before and is missing now/);
});

test("links may only use https: or mailto:, and marks only strong and em", async () => {
  const items = replace(baseItems(), "consent-statement", "consent-v1.en", (item) => {
    item.content = [{ text: "x", href: "javascript:alert(1)" }, { text: "y", marks: ["underline"] }];
    return item;
  });
  const errors = (await checkSnapshot((await writeSnapshot(items)).dir)).join("\n");
  assert.match(errors, /content\/0\/href must match pattern/);
  assert.match(errors, /content\/1\/marks\/0 must be equal to one of the allowed values/);
});

test("only enabled locales are accepted", async () => {
  const items = replace(baseItems(), "legal-document", "terms-v1.en", (item) => { item.locale = "nl"; return item; });
  const errors = (await checkSnapshot((await writeSnapshot(items)).dir)).join("\n");
  assert.match(errors, /\/locale must be equal to one of the allowed values/);
});

test("a release must reference texts published in each of its locales", async () => {
  const items = replace(baseItems(), "legal-release", "beta-1", (item) => { item.documents.privacy = "privacy-v9"; return item; });
  const errors = (await checkSnapshot((await writeSnapshot(items)).dir)).join("\n");
  assert.match(errors, /release beta-1: privacy-v9\.en isn't published/);
});

test("changing the consent statement without raising consentVersion is rejected", async () => {
  const items = [...baseItems(),
    { schemaVersion: 1, type: "consent-statement", version: "consent-v2", locale: "en", content: text("I consent.") },
    release("beta-2", "2027-03-01T00:00:00.000Z", { consentStatementVersion: "consent-v2" })];
  const errors = (await checkSnapshot((await writeSnapshot(items)).dir)).join("\n");
  assert.match(errors, /release beta-2: changing the eligibility or consent statement is material/);
});

test("a release can't take effect before it's published", async () => {
  const items = replace(baseItems(), "legal-release", "beta-1", (item) => { item.publishedAt = "2027-03-01T00:00:00.000Z"; return item; });
  const errors = (await checkSnapshot((await writeSnapshot(items)).dir)).join("\n");
  assert.match(errors, /release beta-1: effectiveAt is before publishedAt/);
});

test("allowances must increase from tier to tier and follow the catalog", async () => {
  const items = replace(baseItems(), "allowance-policy", "allowances-1", (item) => {
    item.tiers[2].limits.debrief = 2;
    return item;
  });
  const errors = (await checkSnapshot((await writeSnapshot(items)).dir)).join("\n");
  assert.match(errors, /debrief must increase from plus to premium/);
});

test("the free tier can't have offers and tiers must be free, paid, paid", async () => {
  const items = replace(baseItems(), "plan-catalog", "catalog-1", (item) => {
    item.tiers[0].offers = item.tiers[1].offers;
    item.tiers[2].kind = "free";
    return item;
  });
  const errors = (await checkSnapshot((await writeSnapshot(items)).dir)).join("\n");
  assert.match(errors, /tiers\/0\/offers must NOT have more than 0 items/);
  assert.match(errors, /tiers\/2\/kind must be equal to constant/);
});

test("files not listed in the index, and non-canonical paths, are rejected", async () => {
  const { dir } = await writeSnapshot(baseItems(), {
    editIndex: (index) => { index.items.find((entry) => entry.id === "site-v1").path = "site/other.json"; },
  });
  await writeFile(path.join(dir, "site/other.json"), "{}");
  const errors = (await checkSnapshot(dir)).join("\n");
  assert.match(errors, /site-settings:site-v1: path must be site\/site-v1\.json/);
  assert.match(errors, /site\/site-v1\.json isn't listed in index\.json/);
});

test("section anchors must be well formed", async () => {
  const items = replace(baseItems(), "legal-document", "privacy-v1.en", (item) => {
    item.sections = [
      { title: "Waitlist", anchor: "waitlist", blocks: [{ type: "paragraph", content: text("A.") }] },
      { title: "Again", anchor: "waitlist", blocks: [{ type: "paragraph", content: text("B.") }] },
      { title: "Bad", anchor: "Not OK", blocks: [{ type: "paragraph", content: text("C.") }] },
    ];
    return item;
  });
  const errors = (await checkSnapshot((await writeSnapshot(items)).dir)).join("\n");
  assert.match(errors, /sections\/2\/anchor must match pattern/);
});

test("duplicate section anchors are rejected", async () => {
  const items = replace(baseItems(), "legal-document", "privacy-v1.en", (item) => {
    item.sections = [
      { title: "Waitlist", anchor: "waitlist", blocks: [{ type: "paragraph", content: text("A.") }] },
      { title: "Again", anchor: "waitlist", blocks: [{ type: "paragraph", content: text("B.") }] },
    ];
    return item;
  });
  const errors = (await checkSnapshot((await writeSnapshot(items)).dir)).join("\n");
  assert.match(errors, /privacy-v1\.en: section anchors must be unique/);
});

test("serialisation is stable: same input, same bytes", () => {
  const first = serialize(doc("terms", "terms-v1"));
  assert.equal(serialize(JSON.parse(first)), first);
  assert.ok(!first.includes("\r"));
  assert.ok(serialize({ text: "Reloom’s “quotes” & <tags>" }).includes("Reloom’s “quotes” & <tags>"));
});

test("a later document version needs a change note", async () => {
  const v2 = doc("privacy", "privacy-v2");
  const without = (await checkSnapshot((await writeSnapshot([...baseItems(), v2])).dir)).join("\n");
  assert.match(without, /privacy-v2\.en: needs a changeNote, because an earlier privacy version is published/);
  assert.doesNotMatch(without, /privacy-v1\.en: needs a changeNote/);
  const withNote = (await checkSnapshot((await writeSnapshot([...baseItems(), { ...v2, changeNote: text("Clearer.") }])).dir)).join("\n");
  assert.equal(withNote, "");
});
