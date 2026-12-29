import { readFileSync } from "node:fs";
import { expect, test as base, type BrowserContext, type Page, type Request, type Route } from "@playwright/test";
import AxeBuilderBase from "@axe-core/playwright";

/**
 * The text of the home page's own JSON-LD block (index.html): the one inline script the security
 * specs let the page hold, once, in <head>, with exactly this text (security review m2, 2026-10-29).
 */
export const OWN_JSON_LD = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(readFileSync("index.html", "utf8"))![1];

/** BrowserContext.setOffline as Playwright has it, before the fixture below wraps it. */
const browserSetOffline = new WeakMap<BrowserContext, BrowserContext["setOffline"]>();

/**
 * Stands in for this computer's own network going down or coming back (a Wi-Fi drop): the
 * browser's network state changes, but no test asked for it.
 */
export async function hostNetwork(context: BrowserContext, state: "offline" | "online") {
  await (browserSetOffline.get(context) ?? context.setOffline.bind(context))(state === "offline");
}

/**
 * WebKit blocks the first worker created after any reload, then logs these itself. The app retries
 * and recovers (START_ATTEMPTS in the runners, ported from Pocket Run), so these exact messages are
 * tolerated in WebKit only.
 */
const WEBKIT_RECOVERED_WORKER_BLOCK = [
  /^Refused to load '[^']+\/assets\/w\/[\w-]+\.js' worker because of Cross-Origin-Embedder-Policy\.$/,
  /^Worker load was blocked by Cross-Origin-Embedder-Policy$/,
  /^Failed to load resource: Worker load was blocked by Cross-Origin-Embedder-Policy$/,
  // Not end-anchored: WebKit's text can carry trailing whitespace, which a bare `$` rejects. Worker
  // bundles only (assets/w/): a blocked main-thread chunk is a real failure.
  /\/assets\/w\/[\w-]+\.js due to access control checks/,
  /\/pyodide\/[\d.]+-heap\d+\/pyodide\.mjs due to access control checks/,
  // A reload or a navigation while the app is still registering its service worker cancels the sw.js download,
  // and WebKit logs the cancelled request this way (Pocket Run CI, 2026-10-12 to 10-15). Harmless:
  // registration happens on the next load. The offline tests prove the service worker really works.
  /^\/[\w.:]+\/sw\.js due to access control checks\.?\s*$/,
];

/**
 * Firefox also logs a console error when a navigation cancels a web font's download: status
 * 2152398850 is NS_BINDING_ABORTED (measured 2026-10-17, a reload right after the first load). The
 * cancelled request itself is covered by the navigation rule in the fixture below.
 */
const FIREFOX_CANCELLED_FONT = /^\[JavaScript Error: "downloadable font: download failed \(.*\): status=2152398850 source: \S+\.woff2"\]$/;

/**
 * WebKit doesn't know the viewport meta's interactive-widget key (index.html asks Chromium to shrink
 * the page for the on-screen keyboard) and logs it as a console error on every load (measured
 * 2026-11-03). It ignores the key, as the message says, and the phone layout reads the keyboard
 * from the visual viewport there (src/ui/keyboard.ts). This exact key only.
 */
const WEBKIT_UNKNOWN_VIEWPORT_KEY = /^Viewport argument key "interactive-widget" not recognized and ignored\.$/;

/**
 * Linux WebKit's network process can fail one of the app's own fonts from the local server with
 * this, and the page falls back to the next font in its stack (CI on a86b85e, 2026-10-31,
 * short-links.spec; never seen locally in 150 runs). Excused in WebKit only, for a hashed .woff2
 * under /assets/, and its console line only when such a font failed in the same tab within 2 s.
 * A missing or broken font is still a failure: an HTTP 404 or a decode error words itself otherwise.
 */
const WEBKIT_FONT_INTERNAL = /^request failed: http:\/\/127\.0\.0\.1:\d+\/assets\/[\w-]+\.woff2 WebKit encountered an internal error$/;
const WEBKIT_INTERNAL_LOG = /^Failed to load resource: WebKit encountered an internal error$/;

/**
 * Linux Chromium can report a short link's fetch as net::ERR_ABORTED after the links fake's
 * route.fulfill answered it 200, with no navigation, though the page read the whole answer: its
 * AES-GCM tag checked and the link opened (CI on a86b85e and 3210c38, 2026-10-31 and 11-01,
 * link-fragment.spec and short-links.spec x2; never seen locally in 114 runs). The app cancels this
 * fetch only past the size cap, which refuses the link. Excused in Chromium only, for a fetch to
 * /api/links/<id> already answered 200; every other cancellation still needs a navigation.
 */
const CHROMIUM_FULFILLED_LINK = /^request failed: http:\/\/127\.0\.0\.1:\d+\/api\/links\/[0-9A-Za-z]{10} net::ERR_ABORTED$/;

/** How each engine words a request it cancelled (not one that failed). Exported for fixture-watch.spec.ts. */
export const CANCELLED =/^(net::ERR_ABORTED|NS_BINDING_ABORTED|Load request cancelled)$/;

/**
 * WebKit: a navigation while the Python worker is still downloading Pyodide cancels those fetches
 * ("Load request cancelled", "due to access control checks" for pyodide-lock.json, the .wasm and the
 * stdlib zip), and Pyodide's parallel downloads that nobody awaits any more surface as these lines
 * (measured 2026-10-17: 1 run in 3 of workspace.spec.ts's first test). Like a cancelled request, they
 * are excused only when a main-frame navigation began within 2 s of them.
 */
const WEBKIT_CANCELLED_WORKER_LOAD = [
  /^Unhandled Promise Rejection: TypeError: Load failed$/,
  /^(Fetch API cannot|Cannot) load http:\/\/127\.0\.0\.1:\d+\/pyodide\/[\d.]+-heap\d+\/(pyodide-lock\.json|pyodide\.asm\.wasm|pyodide\.asm\.mjs|python_stdlib\.zip) due to access control checks\.?\s*$/,
  // A reload during the C/C++ pack's download: Linux WebKit words a cancelled blob: load the same
  // way (cpp-edge.spec, CI 2026-10-23).
  /^(Fetch API cannot|Cannot) load blob:http:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]{36} due to access control checks\.?\s*$/,
];

/**
 * Firefox: the same navigation-cancelled Pyodide download in the Python worker. Playwright's own
 * worker hook logs it as this console error (CI 2026-10-23, workspace.spec.ts's first test), and the
 * cancelled request can reach Playwright after the reload's navigation, so its start doesn't come
 * before one (CI 2026-10-23, design.spec.ts's reload test). Both are excused only when a main-frame
 * navigation began within 2 s of them, as WebKit's lines above are.
 */
const FIREFOX_CANCELLED_WORKER_LOG = /^\[JavaScript Error: "NS_BINDING_ABORTED: " \{file: "chrome:\/\/juggler\/content\/content\/WorkerMain\.js" line: \d+\}\]$/;
// The flowchart's parser files (web-tree-sitter.wasm and the grammars, under /flowchart/<versions>/)
// are fetched the same way and cancelled the same way: CI run 44923442526 (design.spec.ts's reload
// test) saw web-tree-sitter.wasm reported as started 21 ms after the reload's navigation.
const FIREFOX_CANCELLED_RUNTIME = /^request failed: http:\/\/127\.0\.0\.1:\d+\/(pyodide\/[\d.]+-heap\d+|flowchart\/ts[\w.-]+)\/[\w.-]+ NS_BINDING_ABORTED$/;

/**
 * Linux WebKit's media player (GStreamer) sometimes drops its first request for the About page's
 * launch video and fetches it again while the video keeps playing, with no navigation near it (CI
 * runs 40590457063 and 44923442526: cancelled 158 ms and 7 ms after it started). That cancel is the
 * player's own, so it is excused in WebKit for this file only; the launch video's tests assert it plays.
 */
const WEBKIT_MEDIA_PLAYER_CANCEL = /^request failed: http:\/\/127\.0\.0\.1:\d+\/media\/launch-[^ /]+\.mp4 Load request cancelled$/;

/**
 * Fails any test one of whose pages (every tab of the test's context, watchContext below) logs a
 * console error, throws an uncaught exception, or has a request fail or answer with status >= 400.
 * A goto or reload starts a new document and the browser cancels
 * the old one's downloads (a lazy chunk, a font, the Python runtime): such a cancellation is not a
 * failure of the app. So a cancelled request is excused only when a main-frame navigation began
 * after the request started and at most 2 s after it was cancelled (engines report the cancel
 * and the navigation in either order: measured in Firefox and WebKit, 2026-10-17). Every other
 * cancellation, and every other failure, counts.
 * A test can declare extra, specific noise it expects with `test.use(tolerating(/.../))`.
 */
export const test = base.extend<{ consoleErrors: string[]; tolerate: RegExp[] }>({
  tolerate: [[], { option: true }],
  /**
   * The page sees only the network state the test sets. Every request a test makes is to the local
   * server or a page.route fake, yet Chromium and WebKit report this computer's own network in
   * navigator.onLine and the online/offline events (Playwright can only force "offline"; setOffline(false)
   * hands the state back to the computer). A Wi-Fi drop during a long run made Connect say
   * "offline" (Windows System log, 2026-10-26). So navigator.onLine is false only while the test
   * has called context.setOffline(true), and the browser's own online and offline events never
   * reach the page: setOffline sends the page its event itself, as it changes navigator.onLine
   * (the browser's event comes later, and a quick offline-then-online raced it).
   */
  context: async ({ context }, use) => {
    browserSetOffline.set(context, context.setOffline.bind(context));
    await context.addInitScript(() => {
      const g = globalThis as { __testOffline?: boolean };
      Object.defineProperty(Navigator.prototype, "onLine", { configurable: true, enumerable: true, get: () => g.__testOffline !== true });
      // Registered before any page script, so stopping here keeps the event from every listener.
      for (const type of ["online", "offline"]) addEventListener(type, (e) => { if (e.isTrusted) e.stopImmediatePropagation(); }, true);
    });
    const real = browserSetOffline.get(context)!;
    let calls = 0;
    context.setOffline = async (offline: boolean) => {
      // A later document (a reload while offline) starts in this state. Playwright leaves the order
      // of several init scripts undefined, so each carries its call's number and only the newest
      // call's state is kept, whatever order they run in.
      await context.addInitScript(([o, seq]) => {
        const g = globalThis as { __testOffline?: boolean; __testOfflineSeq?: number };
        if ((g.__testOfflineSeq ?? -1) < seq) {
          g.__testOfflineSeq = seq;
          g.__testOffline = o;
        }
      }, [offline, ++calls] as const);
      await real(offline);
      // Pages open now, once the network really is in that state.
      const tell = (o: boolean) => {
        const g = globalThis as { __testOffline?: boolean };
        if ((g.__testOffline === true) === o) return;
        g.__testOffline = o;
        dispatchEvent(new Event(o ? "offline" : "online"));
      };
      await Promise.all(context.pages().map((p) => p.evaluate(tell, offline).catch(() => {})));
    };
    await use(context);
  },
  consoleErrors: [
    async ({ context, page, tolerate }, use, testInfo) => {
      void page; // the default page exists before the watch starts, so it is one of context.pages()
      const watch = watchContext(context, testInfo.project.name, tolerate);
      await use(watch.errors);
      expect(watch.settle(), "console errors and failed requests").toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

/**
 * The fixture's checks for every page of `context`, open now or opened later (a second tab, a
 * popup). The fixture watches the test's own context; a test that makes another context
 * (browser.newContext) watches it with this and checks `settle()` before closing it. `engine` is
 * the project name (testInfo.project.name), `tolerate` what that test declares.
 */
export function watchContext(context: BrowserContext, engine: string, tolerate: RegExp[] = []) {
  const errors: string[] = [];
  const settlers: (() => void)[] = [];
  const seen = new WeakSet<Page>();
  const add = (p: Page) => {
    if (seen.has(p)) return;
    seen.add(p);
    settlers.push(watchPage(p, engine, tolerate, errors));
  };
  for (const p of context.pages()) add(p);
  context.on("page", add);
  return {
    /** What has been recorded so far; the navigation checks are only added by settle(). */
    errors,
    /** Adds what no navigation explains, once the pages are done, and returns every error. */
    settle() {
      context.off("page", add);
      for (const s of settlers.splice(0)) s();
      return errors;
    },
  };
}

/**
 * Watches one page: its console errors, uncaught exceptions, failed requests and status >= 400.
 * Navigations are this page's own, so one tab's reload never excuses another tab's cancellation.
 * Returns the end-of-test check of what only a navigation can explain.
 */
function watchPage(page: Page, engine: string, tolerate: RegExp[], errors: string[]) {
  const tolerated = (text: string) =>
    tolerate.some((re) => re.test(text)) ||
    (engine === "webkit" && WEBKIT_RECOVERED_WORKER_BLOCK.some((re) => re.test(text))) ||
    (engine === "webkit" && WEBKIT_UNKNOWN_VIEWPORT_KEY.test(text)) ||
    (engine === "firefox" && FIREFOX_CANCELLED_FONT.test(text));
  /** Messages a navigation can explain: checked against the navigations once the test ends. */
  const ifNavigated: { text: string; at: number }[] = [];
  /** WebKit's internal-error font failures, and the console lines only one of them explains. */
  const fontFailures: number[] = [];
  const ifFontFailed: { text: string; at: number }[] = [];
  const record = (text: string) => {
    if (tolerated(text)) return;
    if (engine === "webkit" && WEBKIT_INTERNAL_LOG.test(text)) return void ifFontFailed.push({ text, at: Date.now() });
    if (
      (engine === "webkit" && WEBKIT_CANCELLED_WORKER_LOAD.some((re) => re.test(text))) ||
      (engine === "firefox" && FIREFOX_CANCELLED_WORKER_LOG.test(text))
    )
      ifNavigated.push({ text, at: Date.now() });
    else errors.push(text);
  };
  page.on("console", (m) => { if (m.type() === "error") record(m.text()); });
  // WebKit also reports the blocked worker load as a page error (no stack; Playwright splits
  // "Cannot load http://..." at the colon into name and message), so the same list applies.
  page.on("pageerror", (e) => { if (!tolerated(e.message) && !tolerated(`${e.name}:${e.message}`)) record(e.message); });
  // Only a new document counts, marked when its navigation request starts: a same-document change
  // (pushState, a new hash, the app's replaceState) sends none. Not DOMContentLoaded: the first
  // document's fires after the requests its parser found had started, so it would excuse their
  // cancellation with no navigation at all. Late Firefox and WebKit lines are covered by the 2 s
  // window either side in ifNavigated.
  const navigations: number[] = [];
  const startedAt = new WeakMap<Request, number>();
  const cancelled: { text: string; started: number; failed: number; detail: string }[] = [];
  // For a cancellation nothing explains: whether its answer had already come (Chromium reported a
  // short link's fetch the page did read as ERR_ABORTED, no navigation: CI on a86b85e, 2026-10-31).
  const answered = new WeakMap<Request, { status: number; at: number }>();
  const startsDocument = (r: Request) => {
    try {
      return r.isNavigationRequest() && r.frame() === page.mainFrame();
    } catch {
      return false; // a request without a frame (service worker) never starts a document
    }
  };
  page.on("request", (r) => {
    startedAt.set(r, Date.now());
    if (startsDocument(r)) navigations.push(Date.now());
  });
  // When the main frame's document was replaced (framenavigated, which also fires for same-document
  // changes, so it only counts beside a navigation request). The outgoing document keeps running
  // between its navigation's request and this commit, and what it starts then is cancelled by the
  // commit: Chromium 160 (Playwright 1.66) showed it, a chunk the old page imported 2 ms after a
  // reload's request and cancelled 11 ms later (2026-12-24).
  const commits: number[] = [];
  page.on("framenavigated", (f) => { if (f === page.mainFrame()) commits.push(Date.now()); });
  // A tab the test closes ends its document as a navigation does, so what it still had in flight
  // may be cancelled. None of the three engines reported such a cancellation when measured
  // (2026-10-28: a held route, a delayed route and a half-read 10 MB download), so this is a guard.
  page.once("close", () => navigations.push(Date.now()));
  page.on("requestfailed", (r) => {
    const reason = (r.failure()?.errorText ?? "").trim();
    const text = `request failed: ${r.url()} ${reason}`;
    if (tolerated(text)) return;
    if (engine === "webkit" && WEBKIT_FONT_INTERNAL.test(text)) return void fontFailures.push(Date.now());
    if (engine === "firefox" && FIREFOX_CANCELLED_RUNTIME.test(text)) return void ifNavigated.push({ text, at: Date.now() });
    if (engine === "webkit" && WEBKIT_MEDIA_PLAYER_CANCEL.test(text)) return;
    // A request whose start wasn't seen needs a navigation within 2 s either side of the cancel.
    if (CANCELLED.test(reason)) {
      const got = answered.get(r);
      if (engine === "chromium" && got?.status === 200 && r.resourceType() === "fetch" && CHROMIUM_FULFILLED_LINK.test(text)) return;
      const detail = `${r.resourceType()}, ${got ? `answered ${got.status} at ${got.at - (startedAt.get(r) ?? got.at)} ms` : "no answer"}`;
      cancelled.push({ text, started: startedAt.get(r) ?? Date.now() - 2000, failed: Date.now(), detail });
    }
    else errors.push(text);
  });
  page.on("response", (r) => {
    answered.set(r.request(), { status: r.status(), at: Date.now() });
    const text = `HTTP ${r.status()}: ${r.url()}`;
    if (r.status() >= 400 && !tolerated(text)) errors.push(text);
  });
  return () => {
    for (const c of cancelled) {
      if (navigations.some((t) => t >= c.started && t <= c.failed + 2000)) continue;
      // Started by the outgoing document: a navigation away from a page (not the first one, which
      // has no page to leave) was under way when it started, and the new document's commit came
      // after it started and with its cancellation (500 ms either side). A request the new page
      // makes and aborts later stays a failure (fixture-watch.spec.ts).
      const leaving = navigations.slice(1).some((t) => t < c.started && t >= c.started - 2000);
      if (leaving && commits.some((t) => t >= c.started && Math.abs(t - c.failed) <= 500)) continue;
      // The timings say why no navigation explains it (ms from the first navigation).
      const zero = navigations[0] ?? c.started;
      errors.push(`${c.text} (${c.detail}; started ${c.started - zero}, failed ${c.failed - zero}, navigations ${navigations.map((t) => t - zero).join(" ")})`);
    }
    for (const m of ifNavigated) {
      if (!navigations.some((t) => t >= m.at - 2000 && t <= m.at + 2000)) errors.push(m.text);
    }
    for (const m of ifFontFailed) {
      if (!fontFailures.some((t) => t >= m.at - 2000 && t <= m.at + 2000)) errors.push(m.text);
    }
  };
}

/**
 * Options for test.use() that tolerate these messages. Playwright reads an array given to test.use()
 * as its own [value, options] tuple, so `{ tolerate: [a, b] }` would arrive as just `a` (measured).
 */
export const tolerating = (...patterns: RegExp[]) => ({ tolerate: [patterns, { scope: "test" }] as unknown as RegExp[] });

/**
 * Grayscale and blur screenshots for the reading-order check (DESIGN-REFERENCE 1A). A modal
 * <dialog> and its ::backdrop sit in the top layer, which a filter on <html> doesn't reach (the
 * Connect dialog's "gray" shot was still in colour), so an open dialog gets the same filter.
 */
export async function hierarchyShots(page: Page, name: string) {
  for (const [kind, filter] of [["gray", "grayscale(1)"], ["blur", "blur(6px)"]] as const) {
    const tag = await page.addStyleTag({ content: `html{filter:${filter}} dialog[open]{filter:${filter}} dialog[open]::backdrop{backdrop-filter:${filter}}` });
    await page.screenshot({ path: `${name}-${kind}.png`, animations: "disabled" });
    await tag.evaluate((el) => (el as Element).remove());
  }
}

/** Loads `path`, then emulates the colour scheme and reloads (Firefox drops emulation set before the first load). */
export async function openIn(page: Page, path: string, colorScheme?: "light" | "dark") {
  await page.goto(path);
  if (!colorScheme) return;
  await page.emulateMedia({ colorScheme });
  await page.reload();
  expect(await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches), "colour scheme applied").toBe(colorScheme === "dark");
}

// ---------------------------------------------------------------- the workbench (UI specs)

/**
 * Opens the app and waits until the workbench says it is ready (storage open, tabs restored).
 * A load that never ends (Linux WebKit on CI, multitab-edge.spec, 2026-10-30 and 10-31: a second
 * tab's goto passed the 90 s test timeout) names the requests still open, in the error CI shows,
 * so it needs a deadline of its own before the test's.
 */
/**
 * Waits for the page's running animations and transitions to finish (finite ones: the editor's
 * cursor blink never ends). Run it before an axe scan: mid-fade text is part transparent, and axe
 * reports its contrast (the phone's view-in fade, CI runs 44546211530 and 44927330759).
 */
export const settled = async (page: Page) => {
  // A chosen theme is painted inside a view transition, one frame after the click: until the wipe
  // is over the page still shows the old colours and the fades to the new ones have not started,
  // so there is nothing in getAnimations() to wait for yet. The root carries data-theme-wipe from
  // the click until the transition has finished.
  await page.waitForFunction(() => !document.documentElement.hasAttribute("data-theme-wipe"), undefined, { timeout: 15_000 });
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        // Time-driven ones only: a scroll-driven animation (the About page's view() reveal) finishes
        // only when scrolled, so waiting on it never ends (Firefox 1.66.1 runs it, 2026-12-29).
        .filter((a) => a.timeline === document.timeline && a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)), // a cancelled one rejects
    ).then(() => undefined),
  );
};

/**
 * axe, after settled(): every spec scans through this, so no scan reads a fade's part-transparent text
 * (Linux WebKit on CI, 2026-12-29: the phone's view-in fade failed color-contrast in a different spec
 * each run, design.spec then flowchart-look; 1 run in 36 in WSL). Specs had added settled() by hand.
 */
export class AxeBuilder extends AxeBuilderBase {
  private readonly scanned: Page;
  constructor(options: ConstructorParameters<typeof AxeBuilderBase>[0]) {
    super(options);
    this.scanned = options.page;
  }
  override async analyze(): ReturnType<AxeBuilderBase["analyze"]> {
    await settled(this.scanned);
    return super.analyze();
  }
}

export async function openApp(page: Page, path = "/") {
  const open = new Map<Request, number>();
  const started = (r: Request) => void open.set(r, Date.now());
  const ended = (r: Request) => void open.delete(r);
  page.on("request", started);
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);
  try {
    await page.goto(path, { timeout: gotoDeadline() });
  } catch (e) {
    const now = Date.now();
    const pending = [...open].map(([r, at]) => `${r.resourceType()} ${new URL(r.url()).pathname} (${now - at} ms)`);
    throw new Error(`${e instanceof Error ? e.message.split("\n")[0] : String(e)}; requests still open: ${pending.join(", ") || "none"}`);
  } finally {
    page.off("request", started);
    page.off("requestfinished", ended);
    page.off("requestfailed", ended);
  }
  await waitReady(page);
}

/** 15 s before the test's own timeout (at least 10 s); no deadline of its own outside a test (0). */
function gotoDeadline(): number {
  let timeout: number;
  try {
    timeout = base.info().timeout;
  } catch {
    return 0;
  }
  return timeout === 0 ? 0 : Math.max(10_000, timeout - 15_000);
}

export async function waitReady(page: Page) {
  await expect(page.locator("#app")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
}

/**
 * Reads the body of every response whose path `wanted` accepts, for size and content checks.
 * `settled()` waits for every body seen so far and fails the test if one could not be read. A
 * response can also arrive after a test's last check: Playwright's click on a control in the empty
 * workspace moves the pointer over it, which prefetches the editor chunk (workbench.ts), and a read
 * still running when the test ends rejects with "Test ended" (measured in the gate run, 2026-10-18).
 * So each read keeps its own outcome instead of rejecting where nobody awaits it.
 */
export function responseBodies<T>(page: Page, wanted: (path: string) => boolean, read: (path: string, body: Buffer) => T) {
  const reads: Promise<{ path: string; value?: T; error?: string }>[] = [];
  page.on("response", (r) => {
    const path = new URL(r.url()).pathname;
    if (!wanted(path)) return;
    reads.push(r.body().then((b) => ({ path, value: read(path, b) }), (e: unknown) => ({ path, error: String(e) })));
  });
  return {
    /** How many matching responses have arrived so far. */
    count: () => reads.length,
    async settled(): Promise<T[]> {
      const all = await Promise.all(reads);
      expect(all.filter((x) => x.error !== undefined).map((x) => `${x.path}: ${x.error}`), "response bodies that could not be read").toEqual([]);
      return all.map((x) => x.value as T);
    },
  };
}

/**
 * Wraps a page.route handler that awaits route.fetch() before answering. While it waits, the page can
 * drop the request, and answering then throws "Route is already handled!", which fails the test though
 * nothing is wrong (WebKit on the CI runner: design.spec's Shortcuts chunk test, run 40535415597,
 * 2026-10-27). Only that error is ignored: the request it would have answered is gone.
 * Such a route stays unanswered in Playwright's eyes, so `page.unrouteAll({ behavior: "wait" })`
 * waits for it forever: use unrouteAfterFetch instead, which waits for these handlers themselves.
 */
export function afterFetch(handler: (route: Route) => Promise<void>) {
  return async (route: Route) => {
    const running = (async () => {
      try {
        await handler(route);
      } catch (e) {
        if (!String(e).includes("Route is already handled")) throw e;
      }
    })();
    inFlight.add(running);
    try {
      await running;
    } finally {
      inFlight.delete(running);
    }
  };
}

/** afterFetch handlers still running (one test at a time per worker). */
const inFlight = new Set<Promise<void>>();

/**
 * Removes the page's routes once every afterFetch handler has finished. A reload or navigation
 * that cancels a request while its handler awaits route.fetch() makes the answer throw "Route is
 * already handled" (Chromium and Firefox, Playwright 1.64; .claude/verify/probe/route-reload.spec.ts),
 * and Playwright then never counts that handler done: unrouteAll({ behavior: "wait" }) hung until
 * the test timed out (args.spec's reload test, about one Firefox run in three under load).
 */
export async function unrouteAfterFetch(page: Page) {
  await Promise.all([...inFlight].map((p) => p.catch(() => {})));
  await page.unrouteAll();
}

/** Reloads and waits for the workbench to be ready again (downloads the reload cancels don't count). */
export async function reloadApp(page: Page) {
  await page.reload();
  await waitReady(page);
}

export type FileSpec = { name: string; text: string };

/** On narrow screens the file list is a drawer: open it (no-op where the sidebar always shows). */
export async function showFiles(page: Page) {
  // Files is the rail's toggle from 900 px (expanded while the sidebar shows: Workbench keeps it
  // there from 1100 px too) and the view bar's drawer toggle below: the layout must have crossed to
  // the viewport's side first (WebKit reports the new width a frame late), or a desktop "expanded"
  // is read on a phone with the drawer shut.
  await expect(page.locator("#app")).toHaveAttribute("data-narrow", String(isNarrow(page)));
  const toggle = page.locator(".drawer-toggle");
  await expect(toggle).toHaveAttribute("aria-controls", "sidebar");
  // Right after a reload the toggle is drawn a moment after #app's attributes (isVisible doesn't
  // wait): wait for it, or for the list already showing, before deciding to click. Whichever is
  // visible: first() alone takes document order, and on a phone that is the shut drawer's button.
  await expect(page.locator(".drawer-toggle:visible, #file-actions:visible").first()).toBeVisible();
  if ((await toggle.isVisible()) && (await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
    await expect(page.locator("#sidebar")).toBeInViewport();
  }
}

/**
 * Clicks the file list's empty space under the last file, which chooses nothing (New file then
 * goes to the top level). The list is shown first, scrolled to its end, and clicked 4 px above its
 * foot: always the space under
 * the files, however many there are and however tall the list is.
 */
export async function clickTreeSpace(page: Page) {
  await showFiles(page);
  const host = page.locator(".tree-host");
  await host.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await host.click({ position: { x: 20, y: (await host.boundingBox())!.height - 4 } });
}

/** Imports files through the real "Import files" picker (the sidebar's More file actions menu). */
export async function importFiles(page: Page, files: FileSpec[]) {
  await showFiles(page);
  const before = await page.locator(".tree [role=treeitem]").count();
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#file-actions").click();
  await page.getByRole("menuitem", { name: "Import files" }).click();
  await (await chooser).setFiles(files.map((f) => ({ name: f.name, mimeType: "text/plain", buffer: Buffer.from(f.text) })));
  await expect.poll(() => page.locator(".tree [role=treeitem]").count()).toBeGreaterThan(before);
}

/** The tree item for a path. */
export const treeItem = (page: Page, path: string) => page.locator(`.tree [role=treeitem][data-path="${path}"]`);

/**
 * Opens the colour theme picker (Workbench Pro S4): Settings > Appearance itself since the owner's
 * "Inside Settings" (2026-10-30). Opens Settings and returns it, with focus on the chosen theme's radio.
 */
export async function openThemePicker(page: Page) {
  const settings = page.getByRole("dialog", { name: "Settings" });
  if (!(await settings.isVisible())) await page.locator("#settings-button").click();
  await expect(settings.locator("input[name=theme]:checked")).toBeFocused();
  return settings;
}

/** Below 900 px the layout is the phone one (drawer, view switch, no tab strip). */
export const isNarrow = (page: Page) => (page.viewportSize()?.width ?? 1280) < 900;

/** From 1100 px the chart has a board of its own beside the code (Flow Board), not a console tab. */
export const chartOnBoard = (page: Page) => (page.viewportSize()?.width ?? 1280) >= 1100;

/**
 * Shows the flowchart: from 1100 px it is on its own board whenever a file is open (nothing to
 * press: the board is checked to be there); from 900 px the console's Flowchart tab; on phones the
 * Flowchart view.
 */
export async function showChart(page: Page) {
  if (chartOnBoard(page)) {
    // A hidden chart board (Hide flowchart, or focus code) comes back with the code board's Flowchart.
    const toggle = page.locator("#chart-toggle");
    if ((await toggle.isVisible()) && (await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
    await expect(page.locator("#chart-board")).toBeVisible();
  } else await page.locator(isNarrow(page) ? "#view-flowchart" : "#ptab-flowchart").click();
}

/**
 * The file is the active one: the editor is labelled with its path and shown, and its tab is the
 * selected one. Below 900 px there is no tab strip (files switch in the drawer), so there the tab
 * is checked as attached and selected; everywhere else it must be visible too.
 */
/**
 * The code a link's preview shows (src/ui/code-link-dialog.ts): its read-only editor's document.
 * Read from the editor, not from its lines: CodeMirror leaves the far parts of a very long line
 * undrawn until they scroll into view. The view hangs on the content element, where
 * EditorView.findFromDOM finds it (@codemirror/view 6.43: cmTile.root.view); a missing one throws,
 * so an upgrade that moves it fails here rather than reading nothing.
 */
export async function linkPreviewText(page: Page): Promise<string> {
  return page.locator("#code-link-preview .cm-content").evaluate((el) => {
    type Found = { cmTile?: { root?: { view?: { state: { doc: { toString(): string } } } } } };
    const view = (el as unknown as Found).cmTile?.root?.view;
    if (!view) throw new Error("no CodeMirror view on the preview's content element");
    return view.state.doc.toString();
  });
}

export async function expectActive(page: Page, path: string) {
  await expect(page.locator(`.cm-content[aria-label="Code editor, ${path}"]`)).toBeVisible();
  const tab = page.locator(`.tabs [role=tab][title="${path}"]`);
  await expect(tab).toHaveAttribute("aria-selected", "true");
  if (!isNarrow(page)) await expect(tab).toBeVisible();
}

/** Opens a file from the tree and waits until it is the active file. */
export async function openFromTree(page: Page, path: string) {
  await showFiles(page);
  await treeItem(page, path).locator(":scope > .tree-row").click();
  await expectActive(page, path);
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** Replaces the open file's text (typed as one insertion, so auto-closing brackets don't interfere). */
export async function setCode(page: Page, text: string) {
  const content = page.locator(".cm-content");
  await content.click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
  if (text) await page.keyboard.insertText(text);
  else await page.keyboard.press("Delete");
  await expect.poll(async () => squash((await content.evaluate((el) => (el as HTMLElement).innerText)) ?? "")).toBe(squash(text));
}

/** Runs the open file and resolves once that run has finished: its receipt status and the console text. */
export async function run(page: Page, opts: { timeout?: number; input?: string[] } = {}) {
  // A file is open and runnable (opening one is asynchronous: storage is read first).
  await expect(page.locator("#app")).toHaveAttribute("data-runnable", "true");
  const runs = Number((await page.locator("#app").getAttribute("data-runs")) ?? 0);
  await page.locator("#run-button").click();
  for (const line of opts.input ?? []) {
    await expect(page.locator("#app")).toHaveAttribute("data-run", "waiting", { timeout: opts.timeout ?? 45_000 });
    await page.locator("#live-input-field").fill(line);
    await page.locator("#live-input-field").press("Enter");
  }
  await expect(page.locator("#app")).toHaveAttribute("data-runs", String(runs + 1), { timeout: opts.timeout ?? 45_000 });
  return {
    status: await page.locator("#receipt").getAttribute("data-status"),
    output: (await page.locator("#console").textContent()) ?? "",
  };
}

/**
 * On narrow screens: Code is the dock's Code tab; Output and Problems are its Output tab (the whole
 * console) on that console tab. A no-op where all show.
 */
export async function showView(page: Page, view: "code" | "output" | "problems") {
  if (!isNarrow(page)) return;
  if (view !== "code") return showPanel(page, view);
  const tab = page.locator("#view-code");
  if (await tab.isVisible()) await tab.click();
}

/**
 * Shows Output or Problems: below 900 px with the panel's tab once All output has opened the dock,
 * up to 1100 px with the panel's tab (which also opens a collapsed panel). From 1100 px
 * the console has no tabs: the run strip's count opens the problems (a disclosure), and the head's
 * Output button goes back (or, on Output already, the head's toggle opens a collapsed console).
 */
export async function showPanel(page: Page, tab: "output" | "problems" | "checks" | "console") {
  if (isNarrow(page)) {
    // Phones: the dock's Output tab opens the whole console, whose tabs then show.
    const dock = page.locator("#dock-toggle");
    if ((await dock.getAttribute("aria-selected")) !== "true") await dock.click();
    await expect(dock).toHaveAttribute("aria-selected", "true");
    await page.locator(`#ptab-${tab}`).click();
    return;
  }
  // From 900 px the console's tabs (Output | Problems with its count: Workbench from 1100 px too).
  const panel = page.locator("#panel");
  await page.locator(`#ptab-${tab}`).click();
  await expect(panel).toHaveAttribute("data-tab", tab);
  await expect(panel).not.toHaveAttribute("data-collapsed", "true");
}

/** Opens the Input box (text given to the program first) from the panel bar's toggle. */
export async function openInputBox(page: Page) {
  const toggle = page.locator("#input-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(page.locator("#stdin")).toBeVisible();
}

/** Installs the C/C++ pack the way a student does: open a C file, press Download in Output. */
export async function installCpp(page: Page) {
  const runtime = page.locator("#status-runtime");
  await expect(runtime).toHaveAttribute("data-runtime", "cpp");
  await expect(runtime).not.toHaveAttribute("data-state", /^(not-loaded|checking)$/, { timeout: 30_000 });
  if ((await runtime.getAttribute("data-state")) === "absent") {
    await showView(page, "output");
    await page.locator("#pack-download").click();
  }
  await expect(runtime).toHaveAttribute("data-state", /^(idle|booting|ready)$/, { timeout: 120_000 });
}
