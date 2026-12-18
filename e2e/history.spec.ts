// History (Developer profile, stage 1: read-only) against the fake api.github.com (e2e/sync-fake.ts
// serves src/sync/test-helpers.ts's fake, now with List commits and Get a commit). Waits are on
// data-state, data-view and data-count, never on wording. No real account, token or network.
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, importFiles, openApp, openFromTree, reloadApp, setCode, test, tolerating } from "./helpers";
import { connectGitHub, routeGitHub, saveKey, syncCount, waitSync } from "./sync-fake";

test.use({ serviceWorkers: "block" });
test.setTimeout(120_000);

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const RLO = String.fromCodePoint(0x202e);
const HOSTILE = `<img src=x onerror=alert(1)>${RLO}gpj.py`;
const LIST_1 = "https://api.github.com/repos/me/workspace/commits?sha=main&per_page=100&page=1";
const LIST_2 = "https://api.github.com/repos/me/workspace/commits?sha=main&per_page=100&page=2";
// Chromium reports a fetch answered 304 as a failed request (sync-fake.ts); the branch read and
// History's conditional list read are the only conditional requests.
test.use(
  tolerating(
    /^request failed: https:\/\/api\.github\.com\/repos\/me\/workspace\/git\/ref\/heads\/main net::ERR_ABORTED$/,
    /^request failed: https:\/\/api\.github\.com\/repos\/me\/workspace\/commits\?sha=main&per_page=100&page=1 net::ERR_ABORTED$/,
  ),
);

const dialog = (page: Page) => page.locator("dialog#history");
const rows = (page: Page) => page.locator("#history-commits > li > button");

async function developer(page: Page) {
  await openApp(page);
  await page.evaluate(() => localStorage.setItem("codeeditor:settings", JSON.stringify({ profile: "developer" })));
  await reloadApp(page);
}

/** A repository whose head holds `files` exactly as this computer gets them: the first sync asks nothing. */
async function connected(page: Page, files: Record<string, string>) {
  await importFiles(page, Object.entries(files).map(([name, text]) => ({ name, text })));
  const n = await syncCount(page);
  await connectGitHub(page);
  await waitSync(page, n, "synced");
}

/** Runs a palette command by its words (F1: commands only). Returns false when it isn't offered. */
async function command(page: Page, words: string, id: string): Promise<boolean> {
  await page.locator("#palette-button").click();
  const field = page.locator("#palette-input");
  await expect(field).toBeFocused();
  await field.fill(`>${words}`);
  await expect(page.locator("dialog#palette")).toHaveAttribute("data-state", "ready");
  const option = page.locator(`#palette-list [data-command="${id}"]`);
  if ((await option.count()) === 0) {
    await page.keyboard.press("Escape");
    return false;
  }
  await option.click();
  return true;
}

async function openHistory(page: Page) {
  expect(await command(page, "History of this branch", "history"), "History is offered").toBe(true);
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
}

/** Every request the page makes to a host other than the app's own. */
function foreignHosts(page: Page): Set<string> {
  const hosts = new Set<string>();
  const own = new URL(page.url() || "http://127.0.0.1").host;
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.protocol.startsWith("http") && url.host !== own) hosts.add(url.host);
  });
  return hosts;
}

test("a Learner never sees History, even with a repository connected", async ({ page }) => {
  const gh = await routeGitHub(page);
  await gh.fake.remoteCommit({ "main.py": "print('hi')\n" });
  await openApp(page);
  await connected(page, { "main.py": "print('hi')\n" });
  expect(await command(page, "History", "history")).toBe(false);
  // Sync's own commands are there as before.
  await page.locator("#palette-button").click();
  await page.locator("#palette-input").fill(">Sync");
  await expect(page.locator('#palette-list [data-command="sync-message"]')).toHaveCount(1);
  await page.keyboard.press("Escape");
  // No History read (sync's own /git/commits reads are not History's /commits list).
  expect(gh.seen.filter((r) => new URL(r.url).pathname.startsWith("/repos/me/workspace/commits"))).toEqual([]);
});

test("200 commits: opening History costs one request, Load more one more, and nothing goes anywhere but api.github.com", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const gh = await routeGitHub(page);
  for (let i = 1; i <= 200; i++) await gh.fake.remoteCommit({ "main.py": `print(${i})\n` }, { message: `Change ${i}` });
  const policy = (await openApp(page), await page.request.get("/")).headers()["content-security-policy"] ?? "";
  const hosts = foreignHosts(page);
  await page.evaluate(() => localStorage.setItem("codeeditor:settings", JSON.stringify({ profile: "developer" })));
  await reloadApp(page);
  await connected(page, { "main.py": "print(200)\n" });
  const before = gh.seen.length;
  await openHistory(page);
  await expect(page.locator("#history-commits")).toHaveAttribute("data-count", "100");
  expect(gh.seen.slice(before).map((r) => `${r.method} ${r.url}`)).toEqual([`GET ${LIST_1}`]);
  await expect(rows(page).first()).toContainText("Change 200");
  // Dates carry a machine-readable form.
  await expect(rows(page).first().locator("time")).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  await page.locator("#history-more").click();
  await expect(page.locator("#history-commits")).toHaveAttribute("data-count", "200");
  await expect(page.locator("#history-more")).toBeHidden();
  await expect(rows(page).nth(100)).toBeFocused();
  expect(gh.seen.slice(before).map((r) => r.url)).toEqual([LIST_1, LIST_2]);
  // The token went only as the Authorization header, never in a URL.
  for (const r of gh.seen) {
    expect(r.url).not.toContain(gh.token);
    expect(r.headers.authorization).toBe(`Bearer ${gh.token}`);
  }
  expect([...hosts]).toEqual(["api.github.com"]);
  // The page's policy still allows exactly this one outside host for requests.
  expect(policy).toContain("connect-src 'self' https://api.github.com;");
  expect(policy.match(/api\.github\.com/g)).toHaveLength(1);
  expect(policy).not.toMatch(/img-src[^;]*github/);

  // Opened again: one conditional request; nothing new means the cached list.
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  const again = gh.seen.length;
  await openHistory(page);
  await expect(page.locator("#history-commits")).toHaveAttribute("data-count", "100");
  const reopened = gh.seen.slice(again);
  expect(reopened.map((r) => r.url)).toEqual([LIST_1]);
  expect(reopened[0]!.headers["if-none-match"]).toMatch(/^W\//);
});

test("a commit's files, one file before and after side by side, marked - and + (not colour alone), by keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const gh = await routeGitHub(page);
  await gh.fake.remoteCommit({ "main.py": "a = 1\nb = 2\n" }, { message: "First" });
  await gh.fake.remoteCommit({ "main.py": "a = 1\nb = 3\nc = 4\n", "util.py": "x = 1\n" }, { message: "Second\n\nThe body, kept as plain text." });
  await developer(page);
  await connected(page, { "main.py": "a = 1\nb = 3\nc = 4\n", "util.py": "x = 1\n" });
  await openHistory(page);
  await expect(page.locator("#history-commits")).toHaveAttribute("data-count", "2");
  // Keyboard: Tab reaches the first commit, Enter opens it.
  await rows(page).first().focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveAttribute("data-view", "commit");
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await expect(page.locator("#history-commit-title")).toBeFocused();
  await expect(page.locator(".history-message")).toHaveText("The body, kept as plain text.");
  await expect(page.locator("#history-files")).toHaveAttribute("data-count", "2");
  const mainRow = page.locator('#history-files button[data-path="main.py"]');
  await expect(mainRow.locator(".history-status")).toHaveText("Changed");
  await expect(page.locator('#history-files button[data-path="util.py"] .history-status')).toHaveText("Added");
  await mainRow.focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveAttribute("data-view", "diff");
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  const pane = page.locator("#history-diff");
  await expect(pane).toHaveAttribute("data-diff", "side-by-side");
  await expect(pane).toHaveAttribute("data-added", "2");
  await expect(pane).toHaveAttribute("data-removed", "1");
  await expect(pane.locator(".cm-merge-a .history-marks [data-sign=removed]")).toHaveText(["-"]);
  await expect(pane.locator(".cm-merge-b .history-marks [data-sign=added]")).toHaveText(["+", "+"]);
  await expect(pane.locator(".cm-merge-a .cm-content")).toHaveAttribute("aria-readonly", "true");
  await expect(page.locator("#history-diff-summary")).toContainText("2 lines added, 1 line removed");
  const axe = await new AxeBuilder({ page }).include("dialog#history").withTags(AXE_TAGS).analyze();
  expect(axe.violations.map((v) => `${v.id} x${v.nodes.length}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`)).toEqual([]);
  // Back: focus returns to the file that was opened, then to the commit.
  await page.locator("#history-back-diff").click();
  await expect(mainRow).toBeFocused();
  await page.locator("#history-back-list").click();
  await expect(rows(page).first()).toBeFocused();
  const listAxe = await new AxeBuilder({ page }).include("dialog#history").withTags(AXE_TAGS).analyze();
  expect(listAxe.violations.map((v) => v.id)).toEqual([]);
  // Nothing was written to GitHub.
  expect(gh.fake.writes()).toEqual([]);
});

test("hostile commit messages, author names and file names stay inert text, with hidden characters tagged", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const gh = await routeGitHub(page);
  await gh.fake.remoteCommit({ "main.py": "print(1)\n" });
  await developer(page);
  await connected(page, { "main.py": "print(1)\n" });
  // Made on GitHub after the sync: History reads it, the workspace never has it.
  await gh.fake.remoteCommit({ [HOSTILE]: "x = 1\n" }, { message: HOSTILE, author: HOSTILE });
  let alerted = false;
  page.on("dialog", (d) => {
    alerted = true;
    void d.dismiss();
  });
  await openHistory(page);
  const first = rows(page).first();
  const tagged = "<img src=x onerror=alert(1)>[U+202E]gpj.py";
  await expect(first.locator(".history-row-title")).toHaveText(tagged);
  await expect(first.locator(".history-author")).toHaveText(tagged);
  await first.click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await expect(page.locator("#history-commit-title")).toHaveText(tagged);
  await expect(page.locator("#history-files .history-path")).toHaveText(tagged);
  expect(await dialog(page).locator("img").count()).toBe(0);
  expect(await dialog(page).evaluate((el) => el.textContent?.includes(String.fromCodePoint(0x202e)))).toBe(false);
  expect(alerted).toBe(false);
});

test("Compare with the last synced version: the edit on this computer against the synced file", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const gh = await routeGitHub(page);
  await gh.fake.remoteCommit({ "main.py": "print(1)\n" });
  await developer(page);
  await connected(page, { "main.py": "print(1)\n" });
  await openFromTree(page, "main.py");
  await openHistory(page);
  await page.locator("#history-compare-synced").click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await expect(page.locator("#history-diff-summary")).toContainText("No changes");
  await page.keyboard.press("Escape");
  await setCode(page, "print(2)\n");
  const before = gh.seen.length;
  await openHistory(page);
  await page.locator("#history-compare-synced").click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await expect(page.locator("#history-diff")).toHaveAttribute("data-removed", "1");
  await expect(page.locator("#history-diff")).toHaveAttribute("data-added", "1");
  await expect(page.locator("#history-diff .cm-merge-b .cm-content")).toHaveText("print(2)");
  // The list (1) and the synced blob (1): the local text is read here.
  expect(gh.seen.slice(before).filter((r) => r.url.includes("/git/blobs/"))).toHaveLength(1);
  // "Only commits that changed main.py": the list asks with path=.
  await page.locator("#history-back-diff").click();
  await page.locator("#history-only-file").check();
  await expect.poll(() => gh.seen.at(-1)!.url).toContain("path=main.py");
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await expect(page.locator("#history-commits")).toHaveAttribute("data-count", "1");
});

test("offline: what was seen opens from this computer; anything else says it needs a connection", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const gh = await routeGitHub(page);
  await gh.fake.remoteCommit({ "main.py": "a = 1\n" }, { message: "One" });
  await gh.fake.remoteCommit({ "main.py": "a = 2\n" }, { message: "Two" });
  await developer(page);
  await connected(page, { "main.py": "a = 2\n" });
  await openHistory(page);
  await rows(page).first().click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await page.locator('#history-files button[data-path="main.py"]').click();
  await expect(page.locator("#history-diff")).toHaveAttribute("data-diff", "side-by-side");
  await page.keyboard.press("Escape");
  await context.setOffline(true);
  const before = gh.seen.length;
  await openHistory(page);
  await expect(page.locator("#history-commits")).toHaveAttribute("data-count", "2");
  await expect(page.locator(".history-note .history-problem")).toHaveAttribute("data-kind", "offline");
  await rows(page).first().click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await page.locator('#history-files button[data-path="main.py"]').click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await expect(page.locator("#history-diff")).toHaveAttribute("data-diff", "side-by-side");
  // The older commit was never opened: it needs a connection, said in words.
  await page.locator("#history-back-diff").click();
  await page.locator("#history-back-list").click();
  await rows(page).nth(1).click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await expect(page.locator(".history-view:not([hidden]) .history-problem")).toHaveAttribute("data-kind", "offline");
  expect(gh.seen.length).toBe(before);
  await context.setOffline(false);
});

test("on a phone: the whole screen, the unified comparison, nothing wider than the screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gh = await routeGitHub(page);
  await gh.fake.remoteCommit({ "main.py": "a = 1\n" }, { message: "One" });
  await gh.fake.remoteCommit({ "main.py": "a = 2\nb = 1\n" }, { message: "A longer commit title that has to wrap on a phone screen" });
  await developer(page);
  await connected(page, { "main.py": "a = 2\nb = 1\n" });
  await openHistory(page);
  const box = await dialog(page).boundingBox();
  expect(box!.width).toBeLessThanOrEqual(390);
  await rows(page).first().click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await page.locator('#history-files button[data-path="main.py"]').click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await expect(page.locator("#history-diff")).toHaveAttribute("data-diff", "unified");
  await expect(page.locator("#history-diff")).toHaveAttribute("data-added", "2");
  await expect(page.locator("#history-diff .history-marks [data-sign=added]")).toHaveText(["+", "+"]);
  // A removed line has no margin of its own here: it is struck through, not only tinted.
  const removed = page.locator("#history-diff .cm-deletedChunk .cm-deletedLine");
  await expect(removed).toHaveText(["a = 1"]);
  await expect(removed).toHaveCSS("text-decoration-line", "line-through");
  await expect(page.locator("#history-diff-summary")).toContainText("Removed lines are struck through");
  // Restore fits too: the button wraps rather than widening the screen.
  await expect(page.locator("#history-restore-button")).toBeVisible();
  const button = await page.locator("#history-restore-button").boundingBox();
  expect(button!.x + button!.width).toBeLessThanOrEqual(390);
  expect(await dialog(page).evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const axe = await new AxeBuilder({ page }).include("dialog#history").withTags(AXE_TAGS).analyze();
  expect(axe.violations.map((v) => `${v.id} x${v.nodes.length}`)).toEqual([]);
});

// ---------------------------------------------------------------- stage 2: Restore
const confirmation = (page: Page) => page.locator("dialog.confirm[open]");
const restoreBox = (page: Page) => page.locator("#history-restore");
const restoreStatus = (page: Page) => page.locator("#history-restore-status");
const editorOf = (page: Page, path: string) => page.locator(`.cm-content[aria-label="Code editor, ${path}"]`);
const editorText = (page: Page, path: string) => editorOf(page, path).evaluate((el) => (el as HTMLElement).innerText.replace(/\n+$/, ""));

/** History, the commit in row `row` (0: newest), its file `path`: the comparison with Restore below. */
async function openVersion(page: Page, row: number, path: string) {
  await openHistory(page);
  await rows(page).nth(row).click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await page.locator(`#history-files button[data-path="${path}"]`).click();
  await expect(dialog(page)).toHaveAttribute("data-view", "diff");
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
}

test("Restore asks first (Cancel has the focus), then puts the old text back as one undoable edit; only the next sync writes to GitHub", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const gh = await routeGitHub(page);
  await gh.fake.remoteCommit({ "main.py": "a = 1\n" }, { message: "One" });
  await gh.fake.remoteCommit({ "main.py": "a = 2\n" }, { message: "Two" });
  await developer(page);
  await connected(page, { "main.py": "a = 2\n" });
  await openFromTree(page, "main.py");
  const writes = gh.fake.writes().length;
  const commits = gh.fake.commits.size;
  await openVersion(page, 1, "main.py");
  const sha = (await rows(page).nth(1).getAttribute("data-sha"))!.slice(0, 7);
  await expect(restoreBox(page)).toHaveAttribute("data-restore", "offered");
  const button = page.locator("#history-restore-button");
  await expect(button).toHaveText("Restore this version");
  await button.click();
  const ask = confirmation(page);
  await expect(ask).toBeVisible();
  await expect(ask).toHaveAttribute("role", "alertdialog");
  await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(ask.locator(".dialog-title")).toHaveText("Restore main.py?");
  await expect(ask).toContainText(`main.py on this computer will be replaced with the version from commit ${sha} ("One",`);
  await expect(ask).toContainText("brings back what is there now, and so does History");
  await expect(ask).toContainText("Nothing is sent to GitHub now");
  const axe = await new AxeBuilder({ page }).include("dialog.confirm").withTags(AXE_TAGS).analyze();
  expect(axe.violations.map((v) => `${v.id} x${v.nodes.length}`)).toEqual([]);
  await ask.locator("[data-confirm]").click();
  await expect(restoreStatus(page)).toHaveAttribute("data-result", "replaced");
  await expect(restoreStatus(page)).toHaveAttribute("role", "status");
  await expect(restoreStatus(page)).toContainText(`Restored main.py to the version from commit ${sha}.`);
  await expect(button).toBeFocused();
  expect(gh.fake.writes().length, "the restore itself wrote nothing to GitHub").toBe(writes);
  const diffAxe = await new AxeBuilder({ page }).include("dialog#history").withTags(AXE_TAGS).analyze();
  expect(diffAxe.violations.map((v) => `${v.id} x${v.nodes.length}`)).toEqual([]);

  // The editor has it, and the next sync uploads it like typing: one commit with the old bytes, a fast-forward.
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(() => editorText(page, "main.py")).toBe("a = 1");
  await editorOf(page, "main.py").click();
  const n = await syncCount(page);
  await saveKey(page);
  await waitSync(page, n, "synced");
  expect(gh.fake.files()["main.py"]).toBe("a = 1\n");
  expect(gh.fake.commits.size).toBe(commits + 1);
  expect(gh.fake.writes().slice(writes)).toEqual(["POST /git/trees", "POST /git/commits", "PATCH /git/refs/heads/main"]);
  // One Undo takes the whole restore back, even after the sync.
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => editorText(page, "main.py")).toBe("a = 2");
});

test("Restore names changes that aren't synced yet; Cancel changes nothing and says nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const gh = await routeGitHub(page);
  await gh.fake.remoteCommit({ "main.py": "a = 1\n" }, { message: "One" });
  await gh.fake.remoteCommit({ "main.py": "a = 2\n" }, { message: "Two" });
  await developer(page);
  await connected(page, { "main.py": "a = 2\n" });
  await openFromTree(page, "main.py");
  await setCode(page, "a = 99\n");
  await openVersion(page, 1, "main.py");
  await page.locator("#history-restore-button").click();
  await expect(confirmation(page)).toContainText("main.py has changes on this computer that aren't synced yet.");
  await confirmation(page).getByRole("button", { name: "Cancel" }).click();
  await expect(confirmation(page)).toHaveCount(0);
  await expect(restoreStatus(page)).toHaveAttribute("data-result", "cancelled");
  await expect(restoreStatus(page)).toHaveText("");
  await expect(page.locator("#history-restore-button")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect.poll(() => editorText(page, "main.py")).toBe("a = 99");
});

test("Restore's confirmation shows a hostile commit title as inert text; a name the workspace can't hold offers nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const gh = await routeGitHub(page);
  await gh.fake.remoteCommit({ "main.py": "a = 1\n" }, { message: "One" });
  await developer(page);
  await connected(page, { "main.py": "a = 1\n" });
  // Made on GitHub after the sync: History reads it, the workspace never had it.
  await gh.fake.remoteCommit({ "main.py": "a = 3\n", "aux.py": "x = 1\n" }, { message: HOSTILE, author: HOSTILE });
  let alerted = false;
  page.on("dialog", (d) => {
    alerted = true;
    void d.dismiss();
  });
  await openHistory(page);
  await rows(page).first().click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  // "aux" is a reserved name on Windows: listed, never a button, so never restored.
  await expect(page.locator('#history-files [data-path="aux.py"]')).toHaveCount(1);
  await expect(page.locator('#history-files button[data-path="aux.py"]')).toHaveCount(0);
  await page.locator('#history-files button[data-path="main.py"]').click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await page.locator("#history-restore-button").click();
  const ask = confirmation(page);
  await expect(ask).toContainText('("<img src=x onerror=alert(1)>[U+202E]gpj.py",');
  expect(await ask.locator("img").count()).toBe(0);
  expect(await ask.evaluate((el) => el.textContent?.includes(String.fromCodePoint(0x202e)))).toBe(false);
  await page.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  expect(alerted).toBe(false);
});

test("Restore: a deleted file comes back at its path; a version the file already has says so and asks nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const gh = await routeGitHub(page);
  await gh.fake.remoteCommit({ "main.py": "a = 1\n", "util.py": "u = 1\n" }, { message: "One" });
  await gh.fake.remoteCommit({ "util.py": null }, { message: "Drop util" });
  await developer(page);
  await connected(page, { "main.py": "a = 1\n" });
  await openVersion(page, 0, "util.py");
  const button = page.locator("#history-restore-button");
  await expect(button).toHaveText("Restore the version before this commit");
  await button.click();
  await expect(confirmation(page)).toContainText("util.py isn't on this computer now (it was deleted, renamed or moved since), so restoring creates it again at util.py");
  await confirmation(page).locator("[data-confirm]").click();
  await expect(restoreStatus(page)).toHaveAttribute("data-result", "created");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(editorOf(page, "util.py")).toBeVisible();
  await expect.poll(() => editorText(page, "util.py")).toBe("u = 1");
  // The same version again: nothing to ask, nothing changes.
  await openVersion(page, 1, "main.py");
  await page.locator("#history-restore-button").click();
  await expect(restoreStatus(page)).toHaveAttribute("data-result", "same");
  await expect(restoreStatus(page)).toContainText("already has this version's text");
  await expect(confirmation(page)).toHaveCount(0);
  // And the next sync adds util.py again.
  await page.keyboard.press("Escape");
  const n = await syncCount(page);
  await saveKey(page);
  await waitSync(page, n, "synced");
  expect(gh.fake.files()).toEqual({ "main.py": "a = 1\n", "util.py": "u = 1\n" });
});

test("Restore: a read-only second tab sees why it can't restore, and offers no button", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const gh = await routeGitHub(page);
  await gh.fake.remoteCommit({ "main.py": "a = 1\n" }, { message: "One" });
  await gh.fake.remoteCommit({ "main.py": "a = 2\n" }, { message: "Two" });
  await developer(page);
  await connected(page, { "main.py": "a = 2\n" });
  await openVersion(page, 1, "main.py"); // fills History's cache
  await page.keyboard.press("Escape");
  const second = await context.newPage();
  await second.setViewportSize({ width: 1440, height: 900 });
  await routeGitHub(second, {}, gh.fake);
  await openApp(second);
  await expect(second.locator("#app")).toHaveAttribute("data-role", "reader");
  await openVersion(second, 1, "main.py");
  await expect(restoreBox(second)).toHaveAttribute("data-restore", "read-only");
  await expect(second.locator("#history-restore-button")).toHaveCount(0);
  await expect(restoreBox(second)).toContainText("This tab is read-only");
  await second.close();
});

test("Restore offline: a version this computer has seen restores; one it hasn't says it needs reading first", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const gh = await routeGitHub(page);
  await gh.fake.remoteCommit({ "main.py": "a = 1\n" }, { message: "One" });
  await gh.fake.remoteCommit({ "main.py": "a = 2\n" }, { message: "Two" });
  await gh.fake.remoteCommit({ "main.py": "a = 3\n" }, { message: "Three" });
  await developer(page);
  await connected(page, { "main.py": "a = 3\n" });
  await openFromTree(page, "main.py");
  await openVersion(page, 2, "main.py"); // One: its version is now on this computer
  await page.locator("#history-back-diff").click();
  await page.locator("#history-back-list").click();
  await rows(page).nth(1).click(); // Two: its file list only
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await page.keyboard.press("Escape");
  await context.setOffline(true);
  const before = gh.seen.length;
  await openVersion(page, 1, "main.py");
  await expect(restoreBox(page)).toHaveAttribute("data-restore", "unavailable");
  await expect(page.locator("#history-restore-button")).toHaveCount(0);
  await page.locator("#history-back-diff").click();
  await page.locator("#history-back-list").click();
  await rows(page).nth(2).click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await page.locator('#history-files button[data-path="main.py"]').click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
  await page.locator("#history-restore-button").click();
  await confirmation(page).locator("[data-confirm]").click();
  await expect(restoreStatus(page)).toHaveAttribute("data-result", "replaced");
  expect(gh.seen.length).toBe(before);
  await page.keyboard.press("Escape");
  await expect.poll(() => editorText(page, "main.py")).toBe("a = 1");
  await context.setOffline(false);
});
