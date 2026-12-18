// Finds colour-theme candidates for a person to review: `npm run themes:find`.
// A maintainer tool. It only suggests: it adds no theme, is not part of the build, never runs in CI or in
// the browser, and nothing is fetched when students use the site. A person checks each licence and the
// palette's source and adds each theme by hand (README, "Finding new themes").
//
// Sources: the Open VSX Registry's documented search API (category "Themes", by downloads and by rating)
// and the GitHub REST API for each candidate's repository (licence, stars, last push, archived). The
// Visual Studio Marketplace is not called: its terms limit its offerings to Microsoft's own products and
// it documents no query API. Everything fetched is untrusted text: parsed as JSON, escaped for Markdown,
// never executed or imported.
//
//   node scripts/find-themes.mjs [--out <dir>] [--offline <fixture.json>] [--budget 40] [--lookups 15]
//                                [--min-downloads 10000]
//   GITHUB_TOKEN   optional, in the environment only: raises GitHub's 60 requests an hour. Never printed or written.
//
// The report is written to <dir>/find-themes-report.md and .json (default: .claude/find-themes, which Git
// ignores); a directory inside the tracked tree is refused. A 403 or 429 stops the run with a message: a rate
// limit is an error, not a result, and nothing is retried.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FAMILIES } from "../src/theme/families.ts";
import { RateLimitError, clean, createClient, findThemes, isAllowedOutDir, offlineFetch, renderMarkdown, reportOrder } from "./find-themes-lib.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const USAGE = "Usage: node scripts/find-themes.mjs [--out <dir>] [--offline <fixture.json>] [--budget N] [--lookups N] [--min-downloads N]";

const flags = { out: resolve(root, ".claude/find-themes"), offline: null, budget: 40, lookups: 15, minDownloads: 10_000 };
const argv = process.argv.slice(2);
const intFlag = (name, value, min, max) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) fail(`${name} needs a whole number from ${min} to ${max}.`);
  return n;
};
function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => (i + 1 < argv.length ? argv[++i] : fail(`${a} needs a value.\n${USAGE}`));
  if (a === "--out") flags.out = resolve(next());
  else if (a === "--offline") flags.offline = resolve(next());
  else if (a === "--budget") flags.budget = intFlag(a, next(), 3, 60);
  else if (a === "--lookups") flags.lookups = intFlag(a, next(), 0, 30);
  else if (a === "--min-downloads") flags.minDownloads = intFlag(a, next(), 0, 100_000_000);
  else if (a === "--help" || a === "-h") {
    console.log(USAGE);
    process.exit(0);
  } else fail(`Unknown option ${clean(a, 40)}.\n${USAGE}`);
}

if (!isAllowedOutDir(root, flags.out)) fail("--out must be outside the repository or inside its git-ignored .claude folder: the report is never written into the tracked tree.");

let fetchImpl = globalThis.fetch;
let token = (process.env.GITHUB_TOKEN ?? "").trim() || undefined;
let sleep;
if (flags.offline) {
  let fixture;
  try {
    fixture = JSON.parse(readFileSync(flags.offline, "utf8"));
  } catch (e) {
    fail(`Could not read the fixture: ${clean(e instanceof Error ? e.message : "error", 120)}`);
  }
  fetchImpl = offlineFetch(fixture);
  token = undefined;
  sleep = async () => {};
}

const client = createClient({ fetchImpl, userAgent: "execflow-find-themes (maintainer script)", token, budget: flags.budget, sleep });
const known = FAMILIES.map((f) => ({ id: f.id, name: f.name, variants: f.variants.map((v) => ({ id: v.id, label: v.label })) }));

let report;
try {
  report = await findThemes({ client, known, now: Date.now(), budget: flags.budget, minDownloads: flags.minDownloads, lookups: flags.lookups, searchSize: 150, ratingSize: 100 });
} catch (e) {
  if (e instanceof RateLimitError) fail(`Stopped: ${clean(e.message, 400)}\nNo report was written, and nothing was retried.`, 2);
  fail(`Stopped: ${clean(e instanceof Error ? e.message : "error", 300)}\nNo report was written.`);
}

mkdirSync(flags.out, { recursive: true });
const mdPath = resolve(flags.out, "find-themes-report.md");
const jsonPath = resolve(flags.out, "find-themes-report.json");
writeFileSync(mdPath, renderMarkdown(report), "utf8");
writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

const ordered = reportOrder(report.candidates);
console.log(`${report.totals.considered} candidates of ${report.totals.seen} seen; ${report.requests.used} of ${report.requests.budget} requests used${flags.offline ? " (offline fixture)" : ""}.`);
for (const c of ordered.slice(0, 12)) {
  console.log(`  ${clean(c.displayName, 40).padEnd(40)} ${clean(c.licenceSpdx ?? "no licence", 16).padEnd(16)} ${c.alreadyHave ? "already have" : "new"}`);
}
console.log(`Report: ${mdPath}\n        ${jsonPath}`);
