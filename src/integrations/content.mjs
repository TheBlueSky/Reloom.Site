// Ties the /content/v1 contract into the Astro build (docs/content-platform-design.md, section 4.3):
// - before building, checks content/v1, and when CONTENT_PREVIOUS_INDEX is set (a URL or a path), checks that
//   nothing in that earlier index has changed or disappeared;
// - after building, copies content/v1 into dist/content/v1 byte for byte, so the hashes in index.json stay valid, and
//   adds its caching rules to _headers (only then: Cloudflare applies them to 404s too, and an immutable 404 could
//   outlive the first publish);
// - in development, serves content/v1 at /content/v1.
// With `publish: false`, content/v1 is still checked against the contract, but not against the live site and not
// copied into the build: /content/v1 doesn't exist on the site, so nothing is locked yet. Publishing is switched on
// once the CMS reproduces the snapshot byte for byte (docs/content-platform-design.md, section 11).
import { createReadStream } from "node:fs";
import { appendFile, cp, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkSnapshot } from "../../scripts/content/lib.mjs";

// Published content never changes once listed (docs/content-platform-design.md, section 6.1), except the index,
// which lists what's published and must always be fresh.
const CACHE_RULES = `
/content/v1/*
  Cache-Control: public, max-age=31536000, immutable

/content/v1/index.json
  ! Cache-Control
  Cache-Control: no-cache
`;

async function readPreviousIndex(logger) {
  const source = process.env.CONTENT_PREVIOUS_INDEX;
  if (!source) {
    logger.warn("CONTENT_PREVIOUS_INDEX isn't set: skipping the check against previously published content.");
    return undefined;
  }
  if (!/^https?:\/\//.test(source)) return JSON.parse(await readFile(source, "utf8"));
  const response = await fetch(source, { headers: { "cache-control": "no-cache" } });
  // A 404 is expected only before content has ever been published; anything else must stop the build.
  if (response.status === 404 && process.env.CONTENT_FIRST_PUBLISH === "true") {
    logger.warn(`${source} doesn't exist yet: treating this as the first publish.`);
    return undefined;
  }
  if (!response.ok) throw new Error(`Can't read ${source}: HTTP ${response.status}. The build stops rather than skip the check.`);
  return response.json();
}

export default function content({ publish }) {
  if (typeof publish !== "boolean") throw new Error("content(): say whether to publish /content/v1, with { publish: true | false }.");
  let contentDir;
  return {
    name: "reloom-content",
    hooks: {
      "astro:config:done": ({ config }) => {
        contentDir = fileURLToPath(new URL("content/v1/", config.root));
      },
      "astro:build:start": async ({ logger }) => {
        const previousIndex = publish ? await readPreviousIndex(logger) : undefined;
        if (!publish) logger.info("Publishing /content/v1 is off: checking content/v1 against the contract only.");
        const errors = await checkSnapshot(contentDir, { previousIndex });
        if (errors.length) throw new Error(`content/v1 doesn't match the contract:\n${errors.map((e) => `  ✗ ${e}`).join("\n")}`);
        logger.info("content/v1 matches the contract");
      },
      "astro:build:done": async ({ dir, logger }) => {
        if (!publish) return;
        await cp(contentDir, fileURLToPath(new URL("content/v1/", dir)), { recursive: true });
        await appendFile(fileURLToPath(new URL("_headers", dir)), CACHE_RULES);
        logger.info("Copied content/v1 into the build");
      },
      "astro:server:setup": ({ server }) => {
        server.middlewares.use(async (request, response, next) => {
          const url = new URL(request.url ?? "/", "http://localhost");
          if (!url.pathname.startsWith("/content/v1/")) return next();
          const file = path.resolve(contentDir, `.${url.pathname.slice("/content/v1".length)}`);
          const info = file.startsWith(contentDir) ? await stat(file).catch(() => null) : null;
          if (!info?.isFile()) return next();
          response.setHeader("content-type", "application/json; charset=utf-8");
          createReadStream(file).pipe(response);
        });
      },
    },
  };
}
