# Security policy

ExecFlow is a browser-only code editor maintained by one person as a university project. Security
reports are welcome and are read by the maintainer.

## Supported versions

Only the version that is live on the site is supported: the latest release on `main` (its number is
in `package.json` and at the top of [CHANGELOG.md](CHANGELOG.md)). The site is
https://execflow.abhinesh.codes; the old address, https://code-editor.abhinesh.codes, serves the same
build while students move (see "The move to a new address" in the README). Older releases get no
fixes: a fix ships as a new release.

| Version | Supported |
|---|---|
| The latest release on `main` (the live site) | Yes |
| Any earlier release | No |

## Reporting a vulnerability

Please report privately, not in a public issue, pull request or discussion.

Use GitHub's private vulnerability reporting for this repository:

1. Open the repository's main page on GitHub.
2. Open the **Security** tab (GitHub may label it "Security and quality"; if you can't see it, it is
   under the "..." menu).
3. Choose **Report a vulnerability**, fill in the form (a summary, the details, a proof of concept
   and the impact), and choose **Submit report**.

Only you and the maintainer can see the report. If the **Report a vulnerability** button is missing,
open an issue that says only that you have a security report and asks for a private way to send it;
don't put any detail of the problem in that issue.

Please include the release number (the About page or `package.json`), the browser and its version,
and the smallest steps that show the problem. Don't include real access tokens, client secrets or
anyone's private code: a made-up token in the right shape is enough.

What to expect: this is a one-person project, so replies are best effort. A confirmed problem is
fixed in a new release, and the release notes say what was fixed once the fix is live.

GitHub's guide for reporters:
https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability

## Scope

In scope:

- The site's own pages and code (`index.html` and the other HTML pages, `src/`), including the
  service worker, the response headers the build writes (`vite.config.ts`, the `_headers` file), and
  the workers that run students' programs.
- The sign-in relay for "Sign in with GitHub": `functions/api/auth/` (the routes `config`, `token`,
  `refresh` and `revoke`) and its logic in `server/github-auth.ts`.
- The short-link function: `functions/api/links/` (`POST /api/links`, `GET /api/links/<id>`) and
  its logic in `server/short-links.ts` and `server/short-link-shape.ts`.
- Code links (`#code=1.` and `#code=2.` in the address), short links (`/s/<id>#<key>`), zip import,
  and GitHub sync: anything that lets a link, a file or a repository run code, read files or reach
  the network in a way the user didn't choose.
- The build's downloads (`scripts/`), which are pinned by SHA-256: a way to make the build ship a
  file other than the pinned one.

Out of scope:

- GitHub, Cloudflare, Pyodide, clang/LLVM, wasi-sdk, CodeMirror and tree-sitter themselves. Report
  their own bugs to them; a way to exploit one of them through ExecFlow is in scope.
- Preview deployments refusing sign-in or short links: that is by design (their origin isn't in
  `ALLOWED_ORIGIN`, and they have no secret).
- A program that uses up its own run's limits (time, output, memory) in the user's own browser.
- Attacks that need control of the user's device, browser or GitHub account.
- Volume attacks (DDoS) and the documented limits of the short-link counters (below).
- Reports from automated scanners without a demonstrated impact, and social engineering.

## Facts that matter to a reporter

Each of these is what the code does today; the file named is where to check it.

- **No server runs your code.** Python (Pyodide) and C/C++ (clang compiled to WebAssembly) run in
  Web Workers in the browser. Files are kept in the browser's IndexedDB.
- **Content-Security-Policy** (`vite.config.ts`, `directives`): scripts only from the site itself
  plus Cloudflare Web Analytics' beacon (`https://static.cloudflareinsights.com/beacon.min.js`);
  `'wasm-unsafe-eval'` lets WebAssembly compile, but `eval()` and `new Function()` are refused;
  network requests only to the site and `https://api.github.com`; `object-src 'none'`,
  `base-uri 'none'`, `frame-ancestors 'none'`. Styles allow `'unsafe-inline'` because CodeMirror
  injects its stylesheet at run time. The worker bundles (`/assets/w/*`) get a second, stricter
  policy whose network list is the site only.
- **Cross-origin isolation**: every page is sent `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp` (for SharedArrayBuffer, used for typed input and
  Stop). The one exception is `/move`, which drops both headers so the old and new address can hand
  files over with `postMessage` (`src/core/move-protocol.ts`, `src/ui/address-move.ts`).
- **Other headers** on every page: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
  a `Permissions-Policy` that turns off camera, microphone, geolocation, payment and USB, and
  `Strict-Transport-Security: max-age=31536000`. Production builds have no source maps.
- **Python's worker** has storage, network, locks, cross-tab messaging and its own `postMessage`
  removed before any program starts (README, "How it is put together").
- **The sign-in relay stores and logs nothing.** It exists only because exchanging GitHub's one-time
  code and refreshing a token need the app's client secret. It accepts one method per route,
  `application/json` bodies of at most 4 KB, and only requests whose `Origin` exactly matches a
  configured origin (and `Sec-Fetch-Site: same-origin` when sent). The GitHub URLs it calls are
  constants, it follows no redirects, it times out after 10 s, it passes back only listed fields, and
  it sends no CORS headers. Syncing goes from the browser straight to `https://api.github.com`, not
  through the relay.
- **Tokens in the browser**: kept in the tab's memory by default; with "Remember on this device"
  they are stored encrypted (AES-GCM with a non-extractable key) in their own IndexedDB database.
- **The short-link function stores only ciphertext.** The browser encrypts the code with AES-GCM
  (256-bit key, fresh 96-bit IV); the key stays in the link's fragment, which browsers don't send to
  servers. The function stores the encrypted bytes (at most 264 KB) in Workers KV under a random
  10-character id, for 1, 30 or 90 days, and logs nothing. Its per-network limits (50 links made and
  300 opened an hour, 800 made a day) are counted in Cloudflare's Cache API, per data centre, so they
  are approximate by design; a network is kept only as a SHA-256 hash of its IPv4 address or IPv6
  /64, never the address itself.
- **Downloads at build time** (Pyodide's numpy and pandas wheels, the C/C++ pack, the flowchart's
  parser files) are checked against SHA-256 (or, for the npm tarball, SHA-512) values pinned in the
  repository, and nothing downloaded is executed by the build.
