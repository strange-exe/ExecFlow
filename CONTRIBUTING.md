# Contributing to ExecFlow

ExecFlow has one maintainer. Issues and pull requests are welcome; for anything larger than a small
fix, open an issue first so we can agree on the change before you build it. Security problems go
through private reporting instead: see [SECURITY.md](SECURITY.md). Everyone taking part follows the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

You need Node 24.18 (the exact version is in `.node-version`) and npm 11 (README, "Running it").

```sh
npm ci --ignore-scripts
npm run dev
```

- `npm ci --ignore-scripts` installs the exact versions in `package-lock.json` without running any
  package's install scripts. `.npmrc` sets `save-exact=true`, so a package you add is pinned too.
- `npm run dev` runs its `predev` step first, then Vite on http://localhost:5173. The `predev` step
  runs four scripts, in this order:
  1. `scripts/copy-pyodide.mjs` copies Pyodide out of `node_modules/pyodide` into
     `public/pyodide/<version>-heap<MB>/` and caps Python's memory.
  2. `scripts/fetch-pyodide-packages.mjs` downloads the numpy and pandas wheels and their
     dependencies (about 7.5 MB, from Pyodide's CDN), each checked against the SHA-256 in
     Pyodide's own `pyodide-lock.json`.
  3. `scripts/fetch-clang.mjs` builds the C/C++ pack (about 29 MB once packed) from the npm tarball
     of `@yowasp/clang` (SHA-512 pinned) and wasi-sdk-33's sysroot from its GitHub release (SHA-256
     pinned) into `public/clang/`.
  4. `scripts/fetch-flowchart-grammars.mjs` puts the flowchart's three tree-sitter grammars (from
     jsDelivr) and `web-tree-sitter.wasm` (from `node_modules`) into `public/flowchart/`, each
     checked against the SHA-256 pinned in `src/flowchart/pack.ts`.

  Downloads are cached in `node_modules/.cache/`, so later runs work from the cache.

Everything those scripts write is ignored by git (`public/pyodide/`, `public/clang/`,
`public/flowchart/`).

## The checks CI runs, in order

`.github/workflows/ci.yml` runs these on every push to `main` and every pull request. Run the same
chain before you open a pull request:

```sh
npm ci --ignore-scripts
npm run typecheck
node scripts/fetch-clang.mjs
node scripts/fetch-flowchart-grammars.mjs
npm test
npm run build
```

- `npm run typecheck`: TypeScript for the app, the workers, the tooling and the Pages Functions
  (`tsconfig.json`, `tsconfig.worker.json`, `tsconfig.node.json`, `functions/tsconfig.json`).
- The two fetch steps come before the unit tests because some unit tests read the C/C++ pack and
  the flowchart's parser files. Locally, most of those tests are skipped when the files are missing
  (in CI, where `CI` is set, they fail instead), so run the fetch steps (or `npm run dev` once)
  before `npm test`.
- `npm test`: Vitest, first `src/`, then `server/` (the sign-in relay and the short-link function).
- `npm run build`: the `prebuild` step (the same four scripts as `predev`), then the type check
  again, then `vite build` into `dist/`, with Cloudflare Pages' `_headers` file and `/licenses.txt`.

When that job passes, CI runs the end-to-end suite (Playwright) against the production build:
Chromium (with the typing-speed test), Firefox in two shards and WebKit in three, with one worker
each.

There is no linter or formatter configured in this repository; keep to the style of the file you
are editing.

## End-to-end tests

Install the browsers once:

```sh
npx playwright install chromium firefox webkit
```

(On Linux, add `--with-deps` to install the system packages, as CI does.)

Run one spec in one engine:

```sh
npx playwright test e2e/flowchart.spec.ts --project=chromium
```

The project names are `chromium`, `firefox`, `webkit` and `speed` (`playwright.config.ts`). The
config's web server runs `npm run build` and serves the build with `vite preview` on
http://127.0.0.1:4327, so the tests see the deployed site's headers. Notes:

- `PW_PORT` changes the port, so two runs can happen at once. `PW_OUTDIR` builds into another folder
  and skips the prebuild, so the runtimes must already be in `public/`.
- Locally the config uses 4 workers; CI uses 1.
- The typing-speed test runs alone: `npm run e2e:speed`. Naming `e2e/speed.spec.ts` or the `speed`
  project without `--no-deps` runs every engine's tests first.
- `npm run e2e` runs the whole suite in all three engines, then the typing-speed test.

## Commit messages

The history uses one style:

- The first line names the area, a colon, then what changed, as a sentence:
  `Sync: a failed save stops the sync, the share link and the sign-in, and says so`.
  Common areas: `Tests`, `CI`, `Suggestions`, `Sync`, `Share`, `Workbench`, `Languages`.
- A test fix made for a CI failure names the run: `Tests: ... (CI run 44938241479)`.
- A release commit is the version, a colon and the release's title:
  `0.37.0: Newer C++ words, numpy and pandas in suggestions, and no sync after a failed save`.
  `scripts/tag-releases.mjs` relies on exactly this shape.
- When the reason isn't obvious from the first line, add a blank line and say why.

## Releases (the maintainer)

A release is any push that changes what students get (`src/`, `public/`, `functions/`, the HTML
pages). Features bump the minor number, fixes the patch number; the Privacy and Terms pages count
as fixes (the header of `src/about/changelog.ts`).

1. Add the release at the top of `CHANGELOG` in `src/about/changelog.ts`: `version`, `date` (the day
   it goes live, India time, `YYYY-MM-DD`), `title`, and `items`, each `added`, `changed` or `fixed`.
2. Write CHANGELOG.md from it: `node scripts/write-changelog.mjs`. A unit test fails if the two
   differ.
3. Set the same version in `package.json` (`version`) and at the top of `package-lock.json` (its
   two `version` fields for the root package). A unit test fails if the newest changelog entry
   isn't `package.json`'s version.
4. Run the CI chain above, then commit these files as one commit whose first line is
   `X.Y.Z: <title>`.
5. Push to `main`. Every push to `main` is a production deploy (Cloudflare Pages builds it), so
   push only after the chain above passes, and read the CI run for the pushed commit.
6. Tag it: `node scripts/tag-releases.mjs --check` lists releases without a tag, and
   `node scripts/tag-releases.mjs` adds an annotated `vX.Y.Z` tag to each, locally. Pushing tags is
   a separate step: `git push origin --tags`.

## Licence

ExecFlow is under the MIT licence ([LICENSE](LICENSE)). Code copied from elsewhere must keep its
licence notice and be under a licence compatible with MIT; a new bundled npm package needs a
licence file, or the build stops (`vite.config.ts`, `thirdPartyLicenses`).
