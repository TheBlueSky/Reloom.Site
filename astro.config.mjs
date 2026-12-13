// Static build of reloomapp.com. Pages are generated from content/ (docs/content-platform-design.md).
import { defineConfig } from "astro/config";

import content from "./src/integrations/content.mjs";

export default defineConfig({
  site: "https://reloomapp.com",
  // /privacy and /privacy/v3 are files (privacy.html, privacy/v3.html), served without a trailing slash.
  trailingSlash: "never",
  build: {
    format: "file",
    // The Content-Security-Policy in public/_headers allows only same-origin styles, so none are inlined.
    inlineStylesheets: "never",
  },
  // Same reason for scripts: Vite inlines anything under this size, so nothing is.
  vite: { build: { assetsInlineLimit: 0 } },
  // /content/v1 is published: its files can never change once listed. The CMS reproduced content/v1 byte for byte
  // before this was switched on (docs/content-platform-design.md, section 11).
  integrations: [content({ publish: true })],
});
