// Leaving with work GitHub doesn't have (src/ui/sync-leave.ts): hiding or leaving the page syncs at
// once; a sync cut off as the page goes away is completed by the next visit; the browser's "Leave
// site?" prompt shows only while a sync couldn't be completed, from the editing tab of a connected
// workspace, and its beforeunload listener exists only then (back/forward cache).
// GitHub is the fake of e2e/sync-fake.ts (page.route): nothing reaches the network.
// Hidden is simulated (visibilityState plus the event): Playwright's pages are always in view.
import type { Page } from "@playwright/test";
import { expect, importFiles, openApp, setCode, test } from "./helpers";
import { answer, connectGitHub, githubNoise, routeGitHub, saveKey, syncCount, syncNoise, syncStatus, waitSync, type GitHubRoute } from "./sync-fake";

test.use({ serviceWorkers: "block" });
test.use(syncNoise());

const activeTab = (page: Page, path: string) => page.locator(`.tabs [role=tab][aria-selected="true"][title="${path}"]`);

/** Counts the window's beforeunload listeners (set before the app's own scripts run). */
async function countLeaveListeners(page: Page) {
  await page.addInitScript(() => {
    const live = new Set<unknown>();
    const add = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    window.addEventListener = ((type: string, fn: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => {
      if (type === "beforeunload") live.add(fn);
      add(type, fn, o);
    }) as typeof window.addEventListener;
    window.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject, o?: boolean | EventListenerOptions) => {
      if (type === "beforeunload") live.delete(fn);
      remove(type, fn, o);
    }) as typeof window.removeEventListener;
    (window as unknown as { leaveListeners: () => number }).leaveListeners = () => live.size;
  });
}
const leaveListeners = (page: Page) => page.evaluate(() => (window as unknown as { leaveListeners: () => number }).leaveListeners());

/** A repository that already holds main.py exactly as this computer has it. */
async function connectedWorkspace(page: Page, opts: { remember?: boolean } = {}): Promise<{ gh: GitHubRoute; n: number }> {
  const gh = await routeGitHub(page);
  await gh.fake.remoteCommit({ "main.py": "print('hi')\n" });
  await openApp(page);
  await importFiles(page, [{ name: "main.py", text: "print('hi')\n" }]);
  await expect(activeTab(page, "main.py")).toBeVisible();
  const n = await syncCount(page);
  await connectGitHub(page, { remember: opts.remember });
  await waitSync(page, n, "synced");
  return { gh, n: await syncCount(page) };
}

/** An edit the status counts (the autosave stored it). */
async function edit(page: Page, text: string) {
  await setCode(page, text);
  await expect(activeTab(page, "main.py")).not.toHaveAttribute("aria-label", /unsaved/);
  await expect(syncStatus(page)).toHaveAttribute("data-unsynced", "1");
}

const setVisibility = (page: Page, state: "hidden" | "visible") =>
  page.evaluate((s) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => s === "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

/** Closes `page` as a student would (beforeunload runs); returns the prompt types seen, dismissing them. */
async function tryToClose(page: Page): Promise<string[]> {
  const seen: string[] = [];
  page.on("dialog", (d) => {
    seen.push(d.type());
    void d.dismiss();
  });
  await page.close({ runBeforeUnload: true });
  // A prompt keeps the page; without one it closes.
  await expect.poll(() => seen.length > 0 || page.isClosed(), { timeout: 10_000 }).toBe(true);
  return seen;
}

test("hiding the tab syncs an unsynced edit at once, not a minute later", async ({ page }) => {
  const { gh, n } = await connectedWorkspace(page);
  await edit(page, "print('before the bell')\n");
  await expect(syncStatus(page)).toHaveAttribute("data-sync-state", "unsynced");
  await setVisibility(page, "hidden");
  // Well inside the 60 s timer, which would not run while hidden anyway.
  await waitSync(page, n, "synced", 15_000);
  expect(gh.fake.files()).toEqual({ "main.py": "print('before the bell')\n" });
  await setVisibility(page, "visible");
});

test.describe("a sync cut off as the page goes away", () => {
  // The branch move the closed page never heard back about.
  test.use(syncNoise(/^request failed: https:\/\/api\.github\.com\/repos\/me\/workspace\/git\/refs\/heads\/main .+$/));

  test("leaving starts the sync; cut off after GitHub moved the branch, the next visit completes it with nothing lost", async ({ page, context }) => {
    const { gh } = await connectedWorkspace(page, { remember: true });
    await edit(page, "print('cut off')\n");
    let reached!: () => void;
    const atPatch = new Promise<void>((resolve) => (reached = resolve));
    // GitHub carries out the branch move, but the page goes away before the answer arrives.
    await page.route("https://api.github.com/repos/me/workspace/git/refs/heads/main", async (route) => {
      const req = route.request();
      if (req.method() !== "PATCH") return route.fallback();
      const headers = Object.fromEntries(Object.entries(await req.allHeaders()).filter(([name]) => !name.startsWith(":")));
      await gh.fake.fetch(req.url(), { method: "PATCH", headers, body: req.postData() ?? undefined });
      reached();
    });
    const commits = gh.fake.commits.size;
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })));
    await atPatch;
    expect(gh.fake.files()).toEqual({ "main.py": "print('cut off')\n" });
    await page.close();

    // The next visit (the token was remembered): its startup sync finds both sides equal.
    const next = await context.newPage();
    await routeGitHub(next, {}, gh.fake);
    await openApp(next);
    await waitSync(next, 0, "synced");
    await expect(syncStatus(next)).toHaveAttribute("data-unsynced", "0");
    expect(gh.fake.files()).toEqual({ "main.py": "print('cut off')\n" });
    expect(gh.fake.commits.size, "no second commit and no conflict copy").toBe(commits + 1);
    await expect(next.locator(".cm-content")).toContainText("print('cut off')");
    await next.close();
  });
});

test.describe("the leave prompt", () => {
  test.use(syncNoise(...githubNoise(500, "/git/ref/heads/main")));

  test("shows only while a failed sync keeps changes off GitHub, with its listener there only then", async ({ page }) => {
    await countLeaveListeners(page);
    const { gh, n } = await connectedWorkspace(page);
    await expect(syncStatus(page)).toHaveAttribute("data-leave-warning", "off");
    const base = await leaveListeners(page);
    // An edit on its way (the sync on leaving can take it): no prompt yet.
    await edit(page, "print('one')\n");
    await expect(syncStatus(page)).toHaveAttribute("data-leave-warning", "off");
    expect(await leaveListeners(page)).toBe(base);

    gh.fake.interceptors.push((req) => (req.method === "GET" && req.path === "/git/ref/heads/main" ? answer(500, "Server Error") : undefined));
    await saveKey(page);
    await waitSync(page, n, "waiting");
    await expect(syncStatus(page)).toHaveAttribute("data-leave-warning", "on");
    expect(await leaveListeners(page)).toBe(base + 1);
    expect(await tryToClose(page)).toEqual(["beforeunload"]);
    expect(page.isClosed()).toBe(false);

    // GitHub answers again: once synced the listener goes, and closing asks nothing.
    gh.fake.interceptors.length = 0;
    await syncStatus(page).click();
    await waitSync(page, n + 1, "synced");
    await expect(syncStatus(page)).toHaveAttribute("data-leave-warning", "off");
    expect(await leaveListeners(page)).toBe(base);
    expect(gh.fake.files()).toEqual({ "main.py": "print('one')\n" });
    expect(await tryToClose(page)).toEqual([]);
  });

  test("never in a read-only tab, even while the editing tab's sync has failed", async ({ page, context }) => {
    const { gh, n } = await connectedWorkspace(page);
    gh.fake.interceptors.push((req) => (req.method === "GET" && req.path === "/git/ref/heads/main" ? answer(500, "Server Error") : undefined));
    await edit(page, "print('two')\n");
    await saveKey(page);
    await waitSync(page, n, "waiting");
    await expect(syncStatus(page)).toHaveAttribute("data-leave-warning", "on");

    const reader = await context.newPage();
    await routeGitHub(reader, {}, gh.fake);
    await openApp(reader);
    await expect(reader.locator("#app")).toHaveAttribute("data-role", "reader");
    // The reader's status counts the same unsynced change, so only the tab rule keeps it quiet.
    await expect(syncStatus(reader)).toHaveAttribute("data-unsynced", "1");
    await expect(syncStatus(reader)).toHaveAttribute("data-leave-warning", "off");
    await reader.locator(".cm-content").click();
    expect(await tryToClose(reader)).toEqual([]);
  });
});

test("never for a workspace that isn't connected", async ({ page }) => {
  await countLeaveListeners(page);
  await openApp(page);
  await page.locator('.starter[data-language="python"]').click();
  const base = await leaveListeners(page);
  await page.locator(".cm-content").click();
  await page.keyboard.type("# not saved anywhere else");
  await expect(syncStatus(page)).toHaveAttribute("data-sync-state", "not-connected");
  expect(await leaveListeners(page)).toBe(base);
  expect(await tryToClose(page)).toEqual([]);
});
