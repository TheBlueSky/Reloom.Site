// Reads the marketing copy in content/site/{locale}/. It isn't part of the app contract, so it's checked here,
// when the site is built: a missing or misspelt field stops the build with a clear message.
import { readFileSync } from "node:fs";
import path from "node:path";

import { z } from "astro/zod";

const text = z.string().min(1);
const titled = z.object({ title: text, body: text });

const Home = z.object({
  meta: z.object({ title: text, description: text }),
  hero: z.object({ title: text, lead: text, action: text, note: text }),
  moments: z.object({ title: text, examples: text, body: z.array(text).min(1) }),
  steps: z.object({ title: text, items: z.array(titled).length(4) }),
  statement: text,
  privacy: z.object({ title: text, points: z.array(text).min(1), link: text }),
  audience: z.object({ kicker: text, title: text, roles: z.array(text).min(1), moments: z.array(titled).length(3) }),
  invitation: z.object({
    title: text, body: text, label: text, action: text, note: text, confirmation: text, privacyLink: text,
    messages: z.object({ invalid: text, sending: text, done: text, failed: text }),
  }),
  faq: z.object({ title: text, items: z.array(z.object({ question: text, answer: text })).min(1) }),
});

const simplePage = z.object({ title: text, kicker: text, heading: text, body: z.array(text).min(1), back: text });
const Pages = z.object({
  confirmed: simplePage,
  notFound: simplePage,
  legal: z.object({
    effective: text, upcoming: text, earlier: text, newVersion: text, viewNewVersion: text,
    versions: text, versionLabel: text, current: text, whatChanged: text,
  }),
  footer: z.object({ privacy: text, contact: text }),
});

function read<T>(schema: z.ZodType<T>, file: string, locale = "en"): T {
  const location = path.join("content", "site", locale, file);
  const result = schema.safeParse(JSON.parse(readFileSync(path.resolve(location), "utf8")));
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  ${issue.path.join(".") || "/"}: ${issue.message}`).join("\n");
    throw new Error(`${location} doesn't have the expected fields:\n${problems}`);
  }
  return result.data;
}

export const home = () => read(Home, "home.json");
export const pages = () => read(Pages, "pages.json");

/** Fills {name} placeholders in a phrase from content. */
export function fill(phrase: string, values: Record<string, string | number>): string {
  return phrase.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}
