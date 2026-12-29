// "Report a problem..." (src/ui/report-dialog.ts, core/report-problem.ts): a command in the palette's
// Help group that opens a small dialog with a read-only box of the few facts a bug report needs, Copy
// details, and a plain link to the project's public GitHub issues. The app's promise is that nothing
// is uploaded, so it sends nothing itself: opening it and pressing Copy make no request at all, the
// link has no query, and the Content-Security-Policy is the one every page already has. Waits are on
// state (the dialog's data-state and data-copy, focus), never on wording; the real GitHub page is
// never opened (every request to github.com is refused and counted, and the link is only inspected).
import { readFileSync } from "node:fs";
import { AxeBuilder } from "./helpers";
import type { BrowserContext, Page, Request } from "@playwright/test";
import { expect, importFiles, openApp, openFromTree, reloadApp, test, waitReady } from "./helpers";

test.use({ serviceWorkers: "block" });
test.setTimeout(90_000);

const VERSION = (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version;
const ISSUES = "https://github.com/strange-exe/ExecFlow/issues";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** The closed set of facts, in order (src/core/report-problem.ts REPORT_LABELS, pinned by its unit test too). */
const LABELS = [
  "App version",
  "Browser and operating system (as the browser reports them)",
  "Language of the open file",
  "C/C++ pack",
  "Python",
];
const SECRET_CODE = "print('hunter2-secret-code')\n";
const SHOTS = ".claude/verify/report-problem/shots";

const palette = (page: Page) => page.locator("dialog#palette");
const dialog = (page: Page) => page.locator("dialog#report-problem");
const details = (page: Page) => page.locator("#report-details");
const copyButton = (page: Page) => page.locator("#report-copy");
const issuesLink = (page: Page) => page.locator("#report-issues");
const result = (page: Page) => page.locator("#report-result");

/** Every request to github.com is refused and counted: a test never reaches the real site. */
async function guardGitHub(context: BrowserContext) {
  const hits: string[] = [];
  await context.route(/^https?:\/\/([^/]*\.)?github\.com\//, (route) => {
    hits.push(route.request().url());
    return route.abort();
  });
  return hits;
}

/**
 * Records requests to github.com without routing them. Offline nothing can reach GitHub anyway, and in
 * Playwright's Firefox any context route stops the service worker answering the page's own reload
 * (2026-12-29, WSL: the offline reload failed with NS_ERROR_OFFLINE with guardGitHub's route, and passed
 * 2 of 2 without it; Playwright documents service workers for Chromium only, playwright.dev/docs/service-workers).
 */
function watchGitHub(context: BrowserContext) {
  const hits: string[] = [];
  context.on("request", (r) => {
    if (/^https?:\/\/([^/]*\.)?github\.com\//.test(r.url())) hits.push(r.url());
  });
  return hits;
}

/** navigator.clipboard.writeText records what it was given, or refuses when __refuseCopy is set. */
async function recordClipboard(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __copied: string[]; __refuseCopy: boolean };
    w.__copied = [];
    w.__refuseCopy = false;
    const fake = {
      writeText: (text: string) => (w.__refuseCopy ? Promise.reject(new DOMException("Write permission denied.", "NotAllowedError")) : (w.__copied.push(text), Promise.resolve())),
    };
    Object.defineProperty(navigator, "clipboard", { configurable: true, get: () => fake });
  });
}
const copied = (page: Page) => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied);

/** The palette on commands only, the typed words, and the one it lands on chosen with Enter. */
async function chooseReport(page: Page, how: "f1" | "button" = "f1") {
  if (how === "f1") await page.keyboard.press("F1");
  else {
    await page.locator("#palette-button").click();
    await page.keyboard.type(">");
  }
  await expect(palette(page)).toHaveAttribute("data-state", "ready");
  await page.keyboard.type("report a problem");
  await expect(page.locator("#palette-input")).toHaveAttribute("aria-activedescendant", /.+/);
  await expect(page.locator("#palette-list [role=option][aria-selected=true]")).toHaveAttribute("data-command", "report-problem");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
}

/** The box's lines as [label, value]. */
async function facts(page: Page): Promise<[string, string][]> {
  const text = await details(page).inputValue();
  return text.split("\n").map((line) => {
    const at = line.indexOf(": ");
    return [line.slice(0, at), line.slice(at + 2)];
  });
}

test.describe("with a Python file open", () => {
  test.beforeEach(async ({ page, context }) => {
    await guardGitHub(context);
    await recordClipboard(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page);
    await importFiles(page, [{ name: "lab-secret.py", text: SECRET_CODE }]);
    await openFromTree(page, "lab-secret.py");
  });

  test("is in the palette's Help group with no key, and found by bug, issue and feedback", async ({ page }) => {
    await page.locator(".cm-content").click();
    await page.keyboard.press("F1");
    await expect(palette(page)).toHaveAttribute("data-state", "ready");
    const help = page.locator("#palette-list").getByRole("group", { name: "Help" });
    const option = help.locator("[data-command=report-problem]");
    await expect(option).toHaveCount(1);
    // Named by its words alone: no keyboard shortcut (owner's rule).
    await expect(option).toHaveAttribute("aria-label", "Report a problem...");
    await expect(option.locator(".palette-keys")).toHaveCount(0);
    for (const word of ["bug", "issue", "feedback"]) {
      await page.keyboard.type(word);
      await expect(page.locator("#palette-list [role=option][aria-selected=true]"), word).toHaveAttribute("data-command", "report-problem");
      await page.keyboard.press("Control+A");
      await page.keyboard.type(">");
    }
  });

  test("opens a dialog with exactly the five facts in a read-only box, and nothing of the workspace", async ({ page }) => {
    await page.locator(".cm-content").click();
    await chooseReport(page);
    await expect(dialog(page)).toHaveAccessibleName("Report a problem");
    const box = details(page);
    await expect(box).toHaveAttribute("readonly", "");
    await expect(page.locator("label[for=report-details]")).toHaveText("Details");
    await expect(box).toHaveAccessibleName("Details");
    // Focus starts on Copy details, the first thing to do.
    await expect(copyButton(page)).toBeFocused();

    const lines = await facts(page);
    expect(lines.map(([label]) => label)).toEqual(LABELS);
    const userAgent = await page.evaluate(() => navigator.userAgent);
    const byLabel = new Map(lines);
    expect(byLabel.get("App version")).toBe(VERSION);
    expect(byLabel.get(LABELS[1])).toBe(userAgent);
    expect(byLabel.get("Language of the open file")).toBe("Python");
    expect(byLabel.get("C/C++ pack")).toMatch(/^(downloaded|not downloaded|downloading now|not known)/);
    expect(byLabel.get("Python")).toMatch(/^(downloaded|starting now|not downloaded|not known)/);
    // The whole text is what the box holds, and the whole dialog shows no file name or code.
    const text = await details(page).inputValue();
    expect(text.split("\n")).toHaveLength(LABELS.length);
    const everything = (await dialog(page).innerText()) + text;
    for (const leak of ["lab-secret", "hunter2", "main.py", "github.com/me", "ghu_", "workspace"]) expect(everything.toLowerCase(), leak).not.toContain(leak.toLowerCase());

    // The box is read in full: it shows every line without scrolling the dialog or the box.
    const fits = await box.evaluate((el) => el.scrollHeight <= el.clientHeight + 1);
    expect(fits, "the details fit their box").toBe(true);
    await expect(dialog(page).locator("#report-note")).toContainText("public");
    await expect(dialog(page).locator("#report-note")).toContainText("nothing is sent until you post");
    // Read-only: typing into it changes nothing.
    await box.focus();
    await page.keyboard.type("x");
    expect(await box.inputValue()).toBe(text);
  });

  test("Open GitHub issues is an ordinary link to the public issues page, with no query", async ({ page, context }) => {
    const hits = await guardGitHub(context);
    await page.locator(".cm-content").click();
    await chooseReport(page);
    const link = issuesLink(page);
    await expect(link).toHaveAttribute("href", ISSUES);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(link).toHaveAccessibleName(/^Open GitHub issues/);
    expect(await link.evaluate((a) => (a as HTMLAnchorElement).search + (a as HTMLAnchorElement).hash)).toBe("");
    expect(await link.evaluate((a) => a.tagName)).toBe("A");
    // The details are in the box, never in the link.
    expect(decodeURIComponent((await link.getAttribute("href"))!)).not.toContain(VERSION);
    expect(hits, "requests to github.com").toEqual([]);
  });

  test("Copy details puts the box's text on the clipboard and says so", async ({ page }) => {
    await page.locator(".cm-content").click();
    await chooseReport(page);
    await copyButton(page).click();
    await expect(dialog(page)).toHaveAttribute("data-copy", "copied");
    expect(await copied(page)).toEqual([await details(page).inputValue()]);
    await expect(result(page)).toHaveAttribute("data-done", "");
    await expect(result(page)).toHaveAttribute("role", "status");
    await expect(result(page)).toContainText("Copied");
  });

  test("when the browser refuses the clipboard, it says so and selects the text for Ctrl+C", async ({ page }) => {
    await page.locator(".cm-content").click();
    await chooseReport(page);
    await page.evaluate(() => void ((window as unknown as { __refuseCopy: boolean }).__refuseCopy = true));
    await copyButton(page).click();
    await expect(dialog(page)).toHaveAttribute("data-copy", "refused");
    await expect(result(page)).toHaveAttribute("data-tone", "warning");
    await expect(result(page)).toContainText("didn't let ExecFlow copy");
    await expect(details(page)).toBeFocused();
    const sel = await details(page).evaluate((el) => {
      const box = el as HTMLTextAreaElement;
      return { start: box.selectionStart, end: box.selectionEnd, length: box.value.length };
    });
    expect(sel).toEqual({ start: 0, end: sel.length, length: sel.length });
    expect(sel.length).toBeGreaterThan(0);
    expect(await copied(page)).toEqual([]);
  });

  test("Escape closes it and focus goes back to the code; Tab reaches every control", async ({ page }) => {
    await page.locator(".cm-content").click();
    await chooseReport(page);
    await expect(copyButton(page)).toBeFocused();
    // Safari leaves links out of the Tab order unless "Press Tab to highlight each item" is on, and
    // Playwright's WebKit differs by platform (share-design.spec): whether the link is a stop is read
    // from the browser, and the rest of the order is fixed.
    await page.keyboard.press("Tab");
    const linksAreStops = await issuesLink(page).evaluate((a) => a === document.activeElement);
    if (!linksAreStops) expect(test.info().project.name, "only WebKit may skip the link").toBe("webkit");
    // Forward from the dialog's own close button: the box, Close, Copy details, and the link.
    const closeX = dialog(page).locator(".dialog-head .icon-btn");
    await closeX.focus();
    for (const id of linksAreStops ? ["report-details", "report-close", "report-copy", "report-issues"] : ["report-details", "report-close", "report-copy"]) {
      await page.keyboard.press("Tab");
      await expect(page.locator(`#${id}`), id).toBeFocused();
    }
    // And back: Copy details, Close, the box, the close button.
    await copyButton(page).focus();
    for (const id of ["report-close", "report-details"]) {
      await page.keyboard.press("Shift+Tab");
      await expect(page.locator(`#${id}`), id).toBeFocused();
    }
    await page.keyboard.press("Shift+Tab");
    await expect(closeX).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator(".cm-content")).toBeFocused();
    // The Close button closes it too, and it opens again (one at a time, never two).
    await page.keyboard.press("F1");
    await expect(palette(page)).toHaveAttribute("data-state", "ready");
    await page.keyboard.type("report a problem");
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toHaveCount(1);
    await page.locator("#report-close").click();
    await expect(dialog(page)).toHaveCount(0);
  });

  test("reduced motion: nothing in it animates", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
    await page.locator(".cm-content").click();
    await chooseReport(page);
    expect(await dialog(page).evaluate((el) => (el as HTMLElement).getAnimations({ subtree: true }).filter((a) => a.playState === "running").length)).toBe(0);
  });
});

test("a language of C is named C, and a plain text file is none", async ({ page, context }) => {
  await guardGitHub(context);
  await openApp(page);
  await importFiles(page, [
    { name: "hello.c", text: "int main(void) { return 0; }\n" },
    { name: "notes.txt", text: "just notes\n" },
  ]);
  await openFromTree(page, "hello.c");
  await page.locator(".cm-content").click();
  await chooseReport(page);
  expect(new Map(await facts(page)).get("Language of the open file")).toBe("C");
  expect(new Map(await facts(page)).get("C/C++ pack")).toMatch(/^(downloaded|not downloaded|downloading now|not known)/);
  await page.keyboard.press("Escape");
  await openFromTree(page, "notes.txt");
  await page.locator(".cm-content").click();
  await chooseReport(page);
  expect(new Map(await facts(page)).get("Language of the open file")).toBe("none");
});

test("with no file open it still opens, says none, and the C/C++ pack and Python are not known yet", async ({ page, context }) => {
  await guardGitHub(context);
  await openApp(page);
  await chooseReport(page, "button");
  const lines = new Map(await facts(page));
  expect([...lines.keys()]).toEqual(LABELS);
  expect(lines.get("Language of the open file")).toBe("none");
  expect(lines.get("C/C++ pack")).toMatch(/^not known yet/);
  expect(lines.get("Python")).toMatch(/^not known yet/);
  await page.keyboard.press("Escape");
  // Back on the top bar's Search, which opened the palette.
  await expect(page.locator("#palette-button")).toBeFocused();
});

test("opening it and pressing Copy make no request at all, and no page opens", async ({ page, context }) => {
  const hits = await guardGitHub(context);
  await recordClipboard(page);
  await openApp(page);
  // The app fetches its editor (a few chunks and a font) when the pointer first crosses the empty
  // editor area, which it does as a dialog closes under it: let that happen before counting, so it
  // can't land inside the window (the app's own hover-intent load, not this feature's).
  await page.locator("#editor-empty").hover();
  await expect(page.locator("#app")).toHaveAttribute("data-editor-prefetch", /.+/);
  await page.waitForLoadState("networkidle");
  // The first opening fetches the dialog's own code and stylesheet from this site, and nothing else.
  const first: Request[] = [];
  const onFirst = (r: Request) => void first.push(r);
  page.on("request", onFirst);
  await chooseReport(page, "button");
  await copyButton(page).click();
  await expect(dialog(page)).toHaveAttribute("data-copy", "copied");
  page.off("request", onFirst);
  const origin = new URL(page.url()).origin;
  for (const r of first) {
    const u = new URL(r.url());
    // Code, a stylesheet, or a font of the app's own (the palette's first drawing can load one).
    expect(`${r.method()} ${u.origin}${u.pathname}`, "first opening").toMatch(new RegExp(`^GET ${origin.replace(/[.]/g, "\\.")}/assets/[^/]+\\.(js|css|woff2)$`));
    expect(u.search, r.url()).toBe("");
  }
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);

  // The second opening has everything already: no request of any kind, from Playwright's view or the page's own.
  const pages: unknown[] = [];
  context.on("page", (p) => void pages.push(p));
  const second: string[] = [];
  const onSecond = (r: Request) => void second.push(`${r.method()} ${r.url()}`);
  page.on("request", onSecond);
  const resources = () => page.evaluate(() => performance.getEntriesByType("resource").length);
  const before = await resources();
  await chooseReport(page, "button");
  await copyButton(page).click();
  await expect(dialog(page)).toHaveAttribute("data-copy", "copied");
  // A beat for anything late (a beacon, a prefetch): the request events and the resource timeline both stay empty.
  await page.waitForTimeout(500);
  page.off("request", onSecond);
  expect(second, "requests while it is open and Copy is pressed").toEqual([]);
  expect(await resources(), "resource timeline entries").toBe(before);
  expect(pages, "pages opened").toEqual([]);
  expect(hits, "requests to github.com").toEqual([]);
});

test("the page's Content-Security-Policy has no GitHub page or form entry for it: only the API's origin, as before", async ({ page }) => {
  const response = await page.goto("/");
  const csp = (await response!.headerValue("content-security-policy")) ?? "";
  expect(csp).toContain("connect-src 'self' https://api.github.com;");
  expect(csp).toContain("form-action 'self'");
  expect(csp).not.toMatch(/https:\/\/github\.com/);
  expect(csp).not.toContain("navigate-to");
});

test("works in a read-only tab: it reads nothing from the workspace and writes nothing to it", async ({ page, context }) => {
  await guardGitHub(context);
  await recordClipboard(page);
  await openApp(page);
  await importFiles(page, [{ name: "main.py", text: SECRET_CODE }]);
  const second = await context.newPage();
  await recordClipboard(second);
  await openApp(second);
  await expect(second.locator("#app")).toHaveAttribute("data-role", "reader");
  await chooseReport(second, "button");
  await expect(dialog(second)).toBeVisible();
  expect((await facts(second)).map(([label]) => label)).toEqual(LABELS);
  await copyButton(second).click();
  await expect(dialog(second)).toHaveAttribute("data-copy", "copied");
  await expect(issuesLink(second)).toHaveAttribute("href", ISSUES);
  // The tab shows main.py itself; the dialog and its box hold none of it.
  expect((await dialog(second).innerText()) + (await details(second).inputValue())).not.toContain("hunter2");
  expect(await copied(second)).toEqual([await details(second).inputValue()]);
});

test.describe("the real clipboard", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "Playwright grants clipboard permissions in Chromium only");
  test("Copy details puts the text on the system clipboard", async ({ page, context }) => {
    await guardGitHub(context);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openApp(page);
    await chooseReport(page, "button");
    await copyButton(page).click();
    await expect(dialog(page)).toHaveAttribute("data-copy", "copied");
    // Windows keeps line breaks as CRLF on the clipboard: compared by lines.
    expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n")).toBe(await details(page).inputValue());
  });
});

test.describe("on a phone and in both colour schemes", () => {
  for (const scheme of ["light", "dark"] as const) {
    for (const size of [{ name: "desktop", width: 1440, height: 900 }, { name: "phone", width: 390, height: 844 }]) {
      test(`${scheme}, ${size.name}: no axe violation, targets of 44 px on a phone, nothing wider than the screen`, async ({ page, context }, info) => {
        await guardGitHub(context);
        // DESIGN-REFERENCE 6T: load, emulate, reload, then prove the scheme is really active.
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.goto("/");
        await page.emulateMedia({ colorScheme: scheme });
        await page.reload();
        await waitReady(page);
        expect(await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches), "scheme emulated").toBe(scheme === "dark");
        await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
        await chooseReport(page, "button");

        const scan = await new AxeBuilder({ page }).include("dialog#report-problem").withTags(AXE_TAGS).analyze();
        expect(scan.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

        const box = await dialog(page).boundingBox();
        expect(box!.x, "inside the screen, left").toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width, "inside the screen, right").toBeLessThanOrEqual(size.width);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no horizontal scroll").toBe(true);
        expect(await dialog(page).evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "nothing wider than the dialog").toBe(true);

        // WCAG 2.2 target size (24 px) everywhere; 44 px where the touch tokens apply (a phone: tokens.css).
        const floor = size.name === "phone" ? 44 : 24;
        for (const sel of ["#report-close", "#report-copy", "#report-issues", ".dialog-head .icon-btn"]) {
          const b = (await dialog(page).locator(sel).boundingBox())!;
          expect(b.height, `${sel} height`).toBeGreaterThanOrEqual(floor);
          expect(b.width, `${sel} width`).toBeGreaterThanOrEqual(floor);
        }
        // The box shows every line (its text is read in full), also on a phone.
        expect(await details(page).evaluate((el) => el.scrollHeight <= el.clientHeight + 1), "the details fit their box").toBe(true);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `${SHOTS}/${info.project.name}-${scheme}-${size.name}.png`, animations: "disabled" });
      });
    }
  }
});

// With the real service worker: the dialog's code is precached with the rest of the app, so it opens
// and Copy works with no connection; the link only needs one when it is followed.
test.describe("offline", () => {
  test.use({ serviceWorkers: "allow" });
  test.setTimeout(240_000);
  test("opens and copies with no connection", async ({ page, context }) => {
    const hits = watchGitHub(context);
    await recordClipboard(page);
    await openApp(page);
    await page.evaluate(() => document.dispatchEvent(new CustomEvent("codeeditor:offline-wanted")));
    await expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state ?? "none"), { timeout: 120_000 })
      .toBe("activated");
    await page.waitForLoadState("networkidle");
    await context.setOffline(true);
    await reloadApp(page);
    expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), "controlled by the service worker").toBe(true);
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    await chooseReport(page, "button");
    expect((await facts(page)).map(([label]) => label)).toEqual(LABELS);
    await copyButton(page).click();
    await expect(dialog(page)).toHaveAttribute("data-copy", "copied");
    expect(await copied(page)).toEqual([await details(page).inputValue()]);
    await expect(issuesLink(page)).toHaveAttribute("href", ISSUES);
    await context.setOffline(false);
    expect(hits, "requests to github.com").toEqual([]);
  });
});
