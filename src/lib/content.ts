// Reads the /content/v1 snapshot at build time. The build has already checked it against the contract
// (src/integrations/content.mjs), so this only shapes it for the pages.
import { readFileSync } from "node:fs";
import path from "node:path";

export type Mark = "strong" | "em";
export type Span = { text: string; marks?: Mark[]; href?: string };
export type Inline = Span[];
export type Block = { type: "paragraph"; content: Inline } | { type: "list"; items: Inline[] };
export type Section = { title: string; anchor?: string; blocks: Block[] };

export const KINDS = ["terms", "privacy", "acceptable-use", "refunds"] as const;
export type Kind = (typeof KINDS)[number];

export type LegalDocument = {
  kind: Kind;
  version: string;
  locale: string;
  title: string;
  changeNote?: Inline;
  sections: Section[];
};

export type Release = {
  bundleId: string;
  effectiveAt: string;
  publishedAt: string;
  locales: string[];
  documents: Record<Kind, string>;
};

export type SiteSettings = {
  operator: { name: string };
  contacts: { support: string; privacy: string };
};

type IndexEntry = { type: string; id: string; path: string };
type Index = { current: { "site-settings": string }; items: IndexEntry[] };

const ROOT = path.resolve("content/v1");
let loaded: { index: Index; items: Map<string, unknown> } | undefined;

function load() {
  if (loaded) return loaded;
  const read = (file: string) => JSON.parse(readFileSync(path.join(ROOT, file), "utf8"));
  const index: Index = read("index.json");
  const items = new Map(index.items.map((entry) => [`${entry.type}:${entry.id}`, read(entry.path)]));
  loaded = { index, items };
  return loaded;
}

function item<T>(type: string, id: string): T {
  const value = load().items.get(`${type}:${id}`);
  if (!value) throw new Error(`${type} ${id} isn't in content/v1`);
  return value as T;
}

export function siteSettings(): SiteSettings {
  return item("site-settings", load().index.current["site-settings"]);
}

export function legalDocument(version: string, locale = "en"): LegalDocument {
  return item("legal-document", `${version}.${locale}`);
}

function releases(): Release[] {
  return load().index.items
    .filter((entry) => entry.type === "legal-release")
    .map((entry) => item<Release>("legal-release", entry.id))
    .sort((a, b) => a.effectiveAt.localeCompare(b.effectiveAt));
}

export type VersionStatus = "current" | "upcoming" | "earlier";
export type VersionEntry = {
  version: string;
  number: number;
  from: string;
  until?: string;
  status: VersionStatus;
};

/**
 * Every version of a document that a release has put (or will put) in force, oldest first, with the period
 * it applies to. "Now" is the build time: the site is rebuilt daily, so a release switches on its effective day.
 */
export function versionHistory(kind: Kind, now = new Date().toISOString()): VersionEntry[] {
  const entries: VersionEntry[] = [];
  for (const release of releases()) {
    const version = release.documents[kind];
    const last = entries.at(-1);
    if (last?.version === version) continue;
    if (last) last.until = release.effectiveAt;
    entries.push({ version, number: Number(version.split("-v").at(-1)), from: release.effectiveAt, status: "earlier" });
  }
  const current = entries.findLastIndex((entry) => entry.from <= now);
  entries.forEach((entry, i) => {
    entry.status = i === current ? "current" : i > current ? "upcoming" : "earlier";
  });
  return entries;
}

export function formatDate(instant: string): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(instant));
}
