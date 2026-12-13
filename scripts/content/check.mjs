// Checks a /content/v1 snapshot against the contract.
//   node scripts/content/check.mjs [--dir content/v1] [--previous <index.json path or URL>]
// --previous compares against an earlier index (for example the live site's): nothing in it may change or disappear.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { checkSnapshot } from "./lib.mjs";

const { values } = parseArgs({ options: { dir: { type: "string", default: "content/v1" }, previous: { type: "string" } } });

let previousIndex;
if (values.previous) {
  if (/^https?:\/\//.test(values.previous)) {
    const response = await fetch(values.previous, { headers: { "cache-control": "no-cache" } });
    if (!response.ok) {
      console.error(`Can't read ${values.previous}: HTTP ${response.status}`);
      process.exit(1);
    }
    previousIndex = await response.json();
  } else {
    previousIndex = JSON.parse(await readFile(values.previous, "utf8"));
  }
}

const errors = await checkSnapshot(values.dir, { previousIndex });
if (errors.length) {
  for (const error of errors) console.error(`✗ ${error}`);
  console.error(`${errors.length} problem(s) in ${values.dir}`);
  process.exit(1);
}
console.log(`✓ ${values.dir} matches the contract`);
