# Releasing ExecFlow

For the maintainer. How a release is made today, the prepared way to deploy only after CI is green
(not switched on), how to roll back, a checklist, and the tests known to be unstable.

The release steps themselves (changelog, version, commit, tag) are in
[CONTRIBUTING.md](../CONTRIBUTING.md#releases-the-maintainer).

## How deploys work today

Cloudflare Pages' Git integration builds and deploys every push to `main` as production.
`.github/workflows/ci.yml` checks the same push, but nothing waits for it: a push whose tests fail is
already live. Pushes to other branches get preview deployments (if the project's preview branch
control allows them).

## Deploying only after CI is green

Status: **prepared, not enabled.** The workflow is `.github/workflows/deploy.yml.disabled`; GitHub
ignores it until it is renamed to `deploy.yml`.

Every statement below about GitHub or Cloudflare comes from the pages listed under "Sources" at the
end, read on 2026-12-15. Anything those pages don't say is marked **unverified**.

### The options

**A. Turn off Cloudflare's automatic production deployments; GitHub Actions deploys with Wrangler
after CI passes (recommended).** Cloudflare documents both halves: Branch control has an "Enable
automatic production branch deployments" switch, and "For existing Git-integrated projects, you can
manually create deployments using `wrangler pages deploy`". The prepared workflow runs when the CI
workflow completes on `main` (`workflow_run`), only if it succeeded and was a push, only if that
commit is still the tip of `main`, then builds the commit and runs
`npx wrangler pages deploy dist --branch=main` with the Wrangler version pinned in
`package-lock.json` (no third-party deploy action).

**B. Change the production branch to a new branch (say `production`), and let a workflow
fast-forward it to each `main` commit that passed CI.** Cloudflare keeps building production itself,
from the `production` branch. No Cloudflare token is needed: the workflow updates the branch with
the `GITHUB_TOKEN` (the REST "Update a reference" call with `force` false refuses anything but a
fast-forward).

**C. Keep today's setup** and rely on rollback when a bad push goes live.

### What changes, option by option

| | A. Wrangler from Actions | B. Fast-forwarded `production` branch |
|---|---|---|
| Who builds production | GitHub Actions (`npm run build`), the same command Cloudflare runs today | Cloudflare, as today |
| Preview deployments | Unchanged: the Git integration still builds other branches | `main` becomes a preview branch: every push to `main` gets a public preview URL (previews are public unless the project's access policy is turned on) |
| `functions/` (sign-in relay, short links) | Wrangler uploads `functions/` when run from the repository root (documented) | Unchanged |
| Variables, the `GITHUB_CLIENT_SECRET` secret, the `LINKS` KV binding | Stay in the dashboard. **Unverified**: Cloudflare's pages don't say in so many words that dashboard settings apply to Wrangler deployments of a project without a Wrangler config file (this repo has none). Check after the first deploy (below). Adding a Wrangler config file later would make the file "the source of truth" for those settings | Unchanged (they belong to the Production environment) |
| Build caching | Cloudflare's build cache no longer matters for production (Cloudflare doesn't build it); the workflow reuses CI's `node_modules/.cache/` | Unchanged |
| New secret | A Cloudflare API token with **Account, Cloudflare Pages, Edit**, plus the account ID. It is an account permission: it can deploy to (and delete deployments of) every Pages project in that account | None beyond the built-in `GITHUB_TOKEN` with `contents: write` for that one job |
| Known gaps | The token is a long-lived credential; keep it in a GitHub environment limited to `main` | **Unverified**: whether Cloudflare builds a push made by `GITHUB_TOKEN` (GitHub documents only that such pushes don't start workflow runs). **Unverified**: updating a ref is listed under Contents write with "additional permissions"; a fast-forward over a commit that changes `.github/workflows/` may need the Workflows permission, which `GITHUB_TOKEN` doesn't have, so such a release would need a manual `git push origin main:production` |
| Rollback | Cloudflare's rollback (below) | Cloudflare's rollback (below) |

Why A: every step of it is documented by Cloudflare or GitHub except one setting that the first
deploy checks; B depends on two unverified behaviours, one of which would block releases that touch
CI. A's cost is one Cloudflare token, held in a GitHub environment that only `main` can use.

### Setting up option A (the owner, step by step)

Do these in order. Until step 5, nothing changes for students.

1. **Merge** this branch's files. `deploy.yml.disabled` stays disabled.
2. **Cloudflare token.** In the Cloudflare dashboard, create a custom API token with the permission
   Account, **Cloudflare Pages**, **Edit**, for this one account only. Copy the account ID (shown
   in the dashboard). Don't paste either anywhere but step 3.
3. **GitHub environment.** Repository Settings, Environments, New environment, name `production`:
   - Deployment branches and tags: **Selected branches and tags**, add `main`.
   - Environment secrets: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
   - Environment variable: `CLOUDFLARE_PAGES_PROJECT` = the Pages project's name.
   - Optional: Required reviewers (on GitHub Free, only for public repositories). As the only
     maintainer, leave "Prevent self-review" off, or no one can approve.
4. **Preview builds** (optional, saves builds): Cloudflare, the project, Settings, Build, Branch
   control, preview branches: Custom branches, include `*`, exclude `dependabot/*`.
5. **Switch.** Cloudflare, the project, Settings, Build, Branch control: turn off **Enable automatic
   production branch deployments** and save. Then, on `main`, rename
   `.github/workflows/deploy.yml.disabled` to `.github/workflows/deploy.yml`, commit and push. That
   push no longer deploys by itself; when its CI run passes, the Deploy workflow runs.
6. **Check the first deploy:**
   - Actions: the Deploy run is green, and its log names the deployment.
   - Cloudflare, Deployments: the new deployment is listed as **Production** with the commit's
     hash. If it is listed as a preview, the project's production branch isn't `main`: change
     `--branch` in the workflow to match.
   - The live site: the About page shows the new version; `curl -sI https://execflow.abhinesh.codes/`
     shows the `Content-Security-Policy`, `Cross-Origin-Opener-Policy` and
     `Cross-Origin-Embedder-Policy` headers (the `_headers` file was applied).
   - Sign in with GitHub works (the secret and variables applied) and a short link can be made and
     opened (the `LINKS` binding applied).
7. **If step 6 fails:** turn automatic production deployments back on (step 5's switch) and
   rename the workflow back; Cloudflare then deploys the next push as before. Use Rollback (below)
   if the site is broken meanwhile.

## Rollback

Cloudflare Pages keeps earlier deployments and can make one of them production again, without a
rebuild:

1. Cloudflare dashboard, Workers & Pages, the project, **Deployments**.
2. In **All deployments**, open the menu ("...") of the deployment to go back to, and choose
   **Rollback to this deployment**; confirm.

Limits, from Cloudflare's rollback page:

- Only production deployments that built successfully and haven't been deleted can be rollback
  targets; preview deployments can't.
- Deployments older than 30 days are deleted, apart from the 100 most recent ones and the current
  production one; a deleted deployment can't be rolled back to.
- After a rollback you can still roll forward to a newer deployment.
- **Unverified**: whether a rollback also restores the variables, secrets and bindings as they were;
  the page doesn't say. Treat them as project settings that a rollback doesn't change.

After a rollback:

- `main` still holds the bad commit. Fix it or `git revert` it on `main`; with option A that commit
  deploys only after CI passes. Today (no gating) the next push to `main` deploys whatever it holds.
- README "Setting up Sign in with GitHub", step 13: after a security fix to the relay, delete old
  production deployments, whose URLs stay reachable. That also removes them as rollback targets.
- Before rolling back across a release that changed a stored format (the IndexedDB schema,
  `DB_VERSION` in `src/storage/db.ts`; the code link formats `#code=1.` and `#code=2.`; the
  short-link `STORED_VERSION`), check that the older code still opens what the newer one wrote.

## Pre-release checklist

- [ ] The release entry is at the top of `src/about/changelog.ts`, CHANGELOG.md was rewritten
      (`node scripts/write-changelog.mjs`), and `package.json` and `package-lock.json` carry the
      new version.
- [ ] The CI chain passes locally, in order: `npm ci --ignore-scripts`, `npm run typecheck`,
      `node scripts/fetch-clang.mjs`, `node scripts/fetch-flowchart-grammars.mjs`, `npm test`,
      `npm run build` (logs saved in full).
- [ ] The end-to-end suite passed in all three engines for this commit (CI, or `npm run e2e`).
- [ ] `npm audit --omit=dev` shows no high or critical advisory in code the site ships (an advisory
      in a Node-only path of a package, which the browser bundle doesn't include, is noted with the
      reason).
- [ ] If the release touches an attack surface (sign-in, tokens, storage, uploads or imports, links,
      rendering of untrusted text, CSP or headers, the service worker, `functions/`, dependencies,
      CI or deploy), a security audit was run after the change.
- [ ] If a stored format changed (see Rollback), a migration test covers the old format.
- [ ] No secrets in the diff (a staged-changes scan before the commit).
- [ ] After the deploy: the About page shows the version; the browser console is clean on `/`,
      `/about`, `/privacy`, `/terms`, `/licenses`; the headers are present; sign-in and a short link
      work.
- [ ] The release is tagged (`node scripts/tag-releases.mjs`), and the tags are pushed as their own
      step.

## Known unstable tests

Read-only inventory of `e2e/`, `src/` and `server/` on 2026-12-15 (0.37.0). Nothing here was changed.

**Retries and markers.** `playwright.config.ts` sets no `retries`, so one failure fails the run.
There is no `test.fixme`, `test.slow` or `it.todo` anywhere. `test.fail()` is used only on purpose,
in `e2e/fixture.spec.ts:6` and `e2e/fixture-watch.spec.ts` (lines 8, 17, 61, 79, 102, 111, 119):
those tests prove that the console-error fixture really fails a test.

**Engine noise excused after CI-only failures** (`e2e/helpers.ts`; each is excused for one engine
and one exact message, so a real failure still counts):

| Line | Engine | What, and the stated reason |
|---|---|---|
| `e2e/helpers.ts:26` | WebKit | Blocks the first worker after a reload (Cross-Origin-Embedder-Policy); the app retries and recovers. Also a cancelled `sw.js` download during a reload |
| `e2e/helpers.ts:45` | Firefox | A web font download cancelled by a navigation (NS_BINDING_ABORTED) |
| `e2e/helpers.ts:62` | WebKit (Linux) | One of the app's fonts fails with "WebKit encountered an internal error" (CI on a86b85e, 2026-10-31; "never seen locally in 150 runs") |
| `e2e/helpers.ts:73` | Chromium (Linux) | A short link's fetch reported as ERR_ABORTED after the fake answered 200 (CI 2026-10-31 and 11-01; "never seen locally in 114 runs") |
| `e2e/helpers.ts:85` | WebKit | A navigation while Pyodide downloads cancels its fetches ("1 run in 3" of workspace.spec.ts's first test, 2026-10-17); excused only near a navigation |
| `e2e/helpers.ts:100` | Firefox | The same cancelled Pyodide download, logged by Playwright's worker hook (CI 2026-10-23) |
| `e2e/helpers.ts:104` | Firefox | Cancelled Pyodide and flowchart parser downloads reported after the reload's navigation (CI run 44923442526) |
| `e2e/helpers.ts:112` | WebKit (Linux) | The media player drops and re-fetches the About page's launch video (CI runs 40590457063, 44923442526) |

**Skips that depend on what happened at run time** (the test can pass by not running; watch for
these in reports):

| Where | Stated reason |
|---|---|
| `e2e/about.spec.ts:668` | "the video paused by itself before the check" |
| `e2e/code-menu.spec.ts:761`, `e2e/snippet-image.spec.ts:1670` | "this engine sends the second keydown without repeat" |
| `e2e/snippet-image.spec.ts:1470` | the dialog closed only after the render (non-Chromium engines) |
| `e2e/layout.spec.ts:818` | "the pack is installed in this browser profile" |
| `e2e/offline.spec.ts:112`, `:154`, `:245` | this engine's offline emulation doesn't apply to, or route, the service worker's own requests |
| `e2e/forms-a11y.spec.ts:51` | "this engine doesn't report a coarse pointer for touch emulation" |
| `e2e/a11y.spec.ts:786`, `e2e/palette.spec.ts:377` | the engine keeps author colours under forced-colors emulation |
| `e2e/about.spec.ts:633`, `:654` | "this browser can't decode the file" (the launch video) |

The other `test.skip` calls in `e2e/` are fixed per engine or viewport (for example "page.pdf() is
Chromium's", "on phones the code and the chart are separate views") and don't vary between runs.

**Unit tests.** The flowchart tests (`src/flowchart/*.test.ts`) and `src/runner/python-trace.test.ts`
use `withPack ? it : it.skip` (`src/flowchart/fixtures/harness.ts:16`): skipped locally when the
parser files are missing, failing in CI. `src/flowchart/picked.test.ts` has no such guard: on a
fresh clone, `npm test` before `node scripts/fetch-flowchart-grammars.mjs` fails its 5 tests with
"runtime missing: web-tree-sitter.wasm" (seen 2026-12-15). CI is unaffected, since it fetches the
files first.

**CI infrastructure** (`.github/workflows/ci.yml`): browser installs that stalled (41 and 38.6
minutes in WebKit, 564 s and 1085 s in other runs) now have a 5-minute limit per try, one retry and a
browser cache; Firefox runs in two shards and WebKit in three because whole runs passed or neared
the 60-minute job limit (runs 44528226124 and 40535415597).

## Sources

- Cloudflare Pages, Branch deployment controls:
  https://developers.cloudflare.com/pages/configuration/branch-build-controls/
- Cloudflare Pages, Direct Upload: https://developers.cloudflare.com/pages/get-started/direct-upload/
- Cloudflare Pages, Use Direct Upload with continuous integration:
  https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/
- Cloudflare Pages, Rollbacks: https://developers.cloudflare.com/pages/configuration/rollbacks/
- Cloudflare Pages, Preview deployments:
  https://developers.cloudflare.com/pages/configuration/preview-deployments/
- Cloudflare Pages, Build caching: https://developers.cloudflare.com/pages/configuration/build-caching/
- Cloudflare Pages Functions, Bindings: https://developers.cloudflare.com/pages/functions/bindings/
- Cloudflare Pages Functions, Wrangler configuration:
  https://developers.cloudflare.com/pages/functions/wrangler-configuration/
- Cloudflare Pages, GitHub integration (skip flags such as `[CF-Pages-Skip]`):
  https://developers.cloudflare.com/pages/configuration/git-integration/github-integration/
- Wrangler, Pages commands: https://developers.cloudflare.com/workers/wrangler/commands/pages/
- Wrangler, System environment variables:
  https://developers.cloudflare.com/workers/wrangler/system-environment-variables/
- GitHub Actions, Events that trigger workflows (`workflow_run`):
  https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows
- GitHub Actions, Deployments and environments:
  https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments
- GitHub Actions, GITHUB_TOKEN: https://docs.github.com/en/actions/concepts/security/github_token
- GitHub REST, Git references: https://docs.github.com/en/rest/git/refs
- GitHub REST, Permissions required for GitHub Apps:
  https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps
