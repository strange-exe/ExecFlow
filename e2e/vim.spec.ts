// The Vim keys (Developer profile, Settings > Editor > Vim keys; off by default): @replit/codemirror-vim
// in a chunk of its own, fetched only once the keys are on (src/ui/vim-keys.ts). They reach every open
// file, show their mode in the status bar (announced politely, once it settles), and leave the
// app's keys and the way out of the editor working (WCAG 2.1.2: Escape and then Tab from Normal mode).
import AxeBuilder from "@axe-core/playwright";
import type { BrowserContext, Page } from "@playwright/test";
import { expect, importFiles, openApp, openFromTree, reloadApp, settled, test } from "./helpers";

const MOD = process.platform === "darwin" ? "Meta" : "Control";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const FILES = [
  { name: "a.py", text: 'print("from a")\n' },
  { name: "b.py", text: 'print("from b")\n' },
];

const content = (page: Page) => page.locator(".cm-content");
const editor = (page: Page) => page.locator(".cm-editor");
const status = (page: Page) => page.locator("#status-vim");
const editorText = (page: Page) => content(page).evaluate((el) => (el as HTMLElement).innerText);
/**
 * The app's chunks as they arrive, each marked whether it is the Vim chunk (known by a word only
 * codemirror-vim's code holds: chunk names are hashes). A reload revalidates the chunks already
 * read (304, no body of its own), so only 200 answers are read.
 */
function chunks(page: Page) {
  const reads: Promise<boolean>[] = [];
  page.on("response", (r) => {
    if (!/^\/assets\/[^/]+\.js$/.test(new URL(r.url()).pathname) || r.status() !== 200) return;
    reads.push(r.body().then((b) => b.toString("utf8").includes("vim-mode-change")));
  });
  return { count: () => reads.length, vim: async () => (await Promise.all(reads)).filter(Boolean).length };
}

async function setUp(page: Page, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await openApp(page);
  await importFiles(page, FILES);
  await openFromTree(page, "a.py");
  await openFromTree(page, "b.py");
}

/** Settings: the profile, then (Developer only) the Vim keys switch; the dialog is closed again. */
async function choose(page: Page, profile: "Learner" | "Developer", vim?: boolean) {
  await page.locator("#settings-button").click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("radio", { name: profile }).check();
  const box = dialog.getByRole("switch", { name: "Vim keys" });
  if (profile === "Learner") await expect(box).toBeHidden();
  else {
    await expect(box).toHaveAccessibleDescription(/Escape and then Tab still leaves the editor from Normal mode\./);
    if (vim !== undefined) await box.setChecked(vim);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

/** The polite announcer's sentences about the Vim mode, from now on. */
async function watchAnnouncements(page: Page) {
  await page.evaluate(() => {
    const said: string[] = [];
    (window as unknown as { vimSaid: string[] }).vimSaid = said;
    const el = document.querySelector("[data-announcer]")!;
    new MutationObserver(() => {
      const text = el.textContent ?? "";
      if (/mode$/.test(text)) said.push(text);
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { vimSaid: string[] }).vimSaid.slice());
}

/** Vim keys on, in Normal mode, the cursor in the code. */
async function vimOn(page: Page) {
  await choose(page, "Developer", true);
  await expect(editor(page)).toHaveAttribute("data-vim", "normal");
  await content(page).click();
  await expect(content(page)).toBeFocused();
}

test.describe("with the service worker blocked", () => {
  test.use({ serviceWorkers: "block" });

  test("off by default: a learner (even with the switch stored on) and a developer with it off never fetch the Vim keys", async ({ page }) => {
    const loaded = chunks(page);
    await setUp(page);
    await page.locator("#settings-button").click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await expect(dialog.getByRole("radio", { name: "Learner" })).toBeChecked();
    await expect(dialog.getByRole("switch", { name: "Vim keys" })).toBeHidden();
    await page.keyboard.press("Escape");
    // Developer: the switch shows, off, and nothing loads.
    await choose(page, "Developer");
    await page.locator("#settings-button").click();
    await expect(dialog.getByRole("switch", { name: "Vim keys" })).not.toBeChecked();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    await expect(editor(page)).not.toHaveAttribute("data-vim");
    // A learner's entry that says vimMode: true (the switch turned on under Developer earlier)
    // keeps the keys off.
    await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("codeeditor:settings") ?? "{}") as Record<string, unknown>;
      localStorage.setItem("codeeditor:settings", JSON.stringify({ ...saved, profile: "learner", vimMode: true, own: ["vimMode"] }));
    });
    await reloadApp(page);
    await content(page).click();
    await page.keyboard.type("Q");
    await expect.poll(() => editorText(page)).toContain("Q");
    await expect(editor(page)).not.toHaveAttribute("data-vim");
    await expect(status(page)).toBeHidden();
    await page.waitForTimeout(500);
    expect(await loaded.vim(), "Vim chunks fetched").toBe(0);
    expect(loaded.count(), "the check saw the app's chunks").toBeGreaterThan(0);
  });

  test("on: every open file gets the keys, the status bar shows the mode, and a change is said once it settles", async ({ page }) => {
    const loaded = chunks(page);
    await setUp(page);
    const said = await watchAnnouncements(page);
    expect(await loaded.vim(), "no Vim chunk before the switch").toBe(0);
    await vimOn(page);
    expect(await loaded.vim(), "one Vim chunk").toBe(1);
    await expect(status(page)).toBeVisible();
    await expect(status(page)).toHaveText("Vim mode: NORMAL");
    await expect(status(page)).toHaveAttribute("data-mode", "normal");
    await expect(content(page)).toHaveAccessibleDescription(/Vim keys are on\. To move on, press Escape and then Tab in Normal mode/);

    // gg, i: the start of the file in Insert mode, where typing types; Escape: Normal mode.
    await page.keyboard.press("g");
    await page.keyboard.press("g");
    await page.keyboard.press("i");
    await expect(status(page)).toHaveText("Vim mode: INSERT");
    // The starting mode is never said; a change once it has settled.
    await expect.poll(said).toEqual(["Insert mode"]);
    // (No letters: a word would open the suggestion list, whose Escape closes it first.)
    await page.keyboard.type("# ");
    await page.keyboard.press("Escape");
    await expect(status(page)).toHaveText("Vim mode: NORMAL");
    expect(await editorText(page)).toContain("# print");
    await expect.poll(said).toEqual(["Insert mode", "Normal mode"]);
    await page.keyboard.press("v");
    await expect(status(page)).toHaveText("Vim mode: VISUAL");
    await expect.poll(said).toEqual(["Insert mode", "Normal mode", "Visual mode"]);
    await page.keyboard.press("Escape");
    await expect(status(page)).toHaveText("Vim mode: NORMAL");
    await expect.poll(said).toEqual(["Insert mode", "Normal mode", "Visual mode", "Normal mode"]);
    // A burst that ends where it began (v, Escape at once) says nothing.
    await page.keyboard.press("v");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(1200);
    expect(await said()).toEqual(["Insert mode", "Normal mode", "Visual mode", "Normal mode"]);

    // The file opened before the keys were on has them too.
    await page.locator('.tabs [role=tab][title="a.py"]').click();
    await expect(page.locator('.cm-content[aria-label="Code editor, a.py"]')).toBeVisible();
    await expect(editor(page)).toHaveAttribute("data-vim", "normal");
    await content(page).click();
    await page.keyboard.press("g");
    await page.keyboard.press("g");
    await page.keyboard.press("x"); // Vim's x deletes the letter under the cursor
    await expect.poll(() => editorText(page)).not.toContain('print("from a")');

    await settled(page);
    const axe = await new AxeBuilder({ page }).include("#status-vim").include(".cm-editor").withTags(AXE_TAGS).analyze();
    expect(axe.violations.map((v) => `${v.id} x${v.nodes.length}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`)).toEqual([]);

    // Off again: the editor's own keys, the status slot hidden, the usual help.
    await choose(page, "Developer", false);
    await expect(editor(page)).not.toHaveAttribute("data-vim");
    await expect(status(page)).toBeHidden();
    await expect(content(page)).toHaveAccessibleDescription(/^Tab indents\./);
  });

  test("a keyboard-only user leaves the editor from every Vim mode: Escape until Normal mode, then Escape and Tab", async ({ page }) => {
    await setUp(page);
    await vimOn(page);
    const leaves = async (how: string) => {
      const before = await editorText(page);
      await page.keyboard.press("Tab");
      await expect(content(page), how).not.toBeFocused();
      expect(await editorText(page), `${how}: Tab changed the text instead of leaving`).toBe(before);
      await content(page).click();
      await expect(editor(page)).toHaveAttribute("data-vim", "normal");
    };
    // Normal mode: Escape, then Tab.
    await page.keyboard.press("Escape");
    await leaves("Normal mode: Escape, Tab");
    // Insert mode: Escape to Normal mode, Escape, then Tab.
    await page.keyboard.press("i");
    await expect(editor(page)).toHaveAttribute("data-vim", "insert");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await leaves("Insert mode: Escape, Escape, Tab");
    // Visual mode likewise.
    await page.keyboard.press("v");
    await expect(editor(page)).toHaveAttribute("data-vim", "visual");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await leaves("Visual mode: Escape, Escape, Tab");
    // Tab-moves-focus mode (Ctrl+M) still works, in Insert mode too.
    const tabFocus = process.platform === "darwin" ? "Shift+Alt+M" : "Control+M";
    await page.keyboard.press("i");
    await expect(editor(page)).toHaveAttribute("data-vim", "insert");
    const before = await editorText(page);
    await page.keyboard.press(tabFocus);
    await page.keyboard.press("Tab");
    await expect(content(page), "Ctrl+M, then Tab").not.toBeFocused();
    expect(await editorText(page), "Ctrl+M, then Tab: the text is unchanged").toBe(before);
    await content(page).click();
    await page.keyboard.press(tabFocus);
  });

  test("the app's keys still work in Vim's Normal mode: Ctrl+P, F1, Ctrl+S, Ctrl+Enter; with the list open Escape closes it first", async ({ page }) => {
    await setUp(page);
    await vimOn(page);
    const palette = page.locator("dialog#palette");
    // Lower-case p, as a real Ctrl+P sends it (Playwright's "P" is key "P", which Vim never maps).
    await page.keyboard.press(`${MOD}+p`);
    await expect(palette).toHaveAttribute("data-mode", "all");
    await expect(page.locator("#palette-input")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
    await expect(content(page)).toBeFocused();
    await page.keyboard.press("F1");
    await expect(palette).toHaveAttribute("data-mode", "commands");
    await page.keyboard.press("Escape");
    await expect(content(page)).toBeFocused();

    // An edit in Normal mode (A appends # at the line's end; Escape), then Ctrl+S saves it at once.
    await page.keyboard.press("g");
    await page.keyboard.press("g");
    await page.keyboard.press("A");
    await page.keyboard.type(" #");
    await page.keyboard.press("Escape");
    await expect(editor(page)).toHaveAttribute("data-vim", "normal");
    await page.keyboard.press(`${MOD}+s`);
    await expect(page.locator('.tab[data-dirty="true"]')).toHaveCount(0);
    await reloadApp(page);
    await expect(content(page)).toContainText('print("from b") #');
    await content(page).click();
    await expect(editor(page)).toHaveAttribute("data-vim", "normal");

    // Ctrl+Enter runs the file.
    const app = page.locator("#app");
    await expect(app).toHaveAttribute("data-runnable", "true");
    const runs = Number((await app.getAttribute("data-runs")) ?? 0);
    await page.keyboard.press(`${MOD}+Enter`);
    await expect(app).toHaveAttribute("data-runs", String(runs + 1), { timeout: 60_000 });
    await expect(page.locator("#console")).toContainText("from b");

    // Insert mode with the suggestion list open: Escape closes the list and stays in Insert mode.
    await content(page).click();
    await page.keyboard.press("o");
    await expect(editor(page)).toHaveAttribute("data-vim", "insert");
    await page.keyboard.press("Control+Space");
    const list = page.getByRole("listbox", { name: "Suggestions" });
    await expect(list).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(editor(page)).toHaveAttribute("data-vim", "insert");
    await page.keyboard.press("Escape");
    await expect(editor(page)).toHaveAttribute("data-vim", "normal");
  });

  test("the Shortcuts list has the Vim keys' rows only while they are on, and Learner turns them off without forgetting the switch", async ({ page }) => {
    await setUp(page);
    const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    const vimRows = dialog.getByRole("heading", { name: "Vim keys" });
    await page.locator("#shortcuts-button").click();
    await expect(dialog).toBeVisible();
    await expect(vimRows).toHaveCount(0);
    await page.keyboard.press("Escape");

    await vimOn(page);
    await page.locator("#shortcuts-button").click();
    await expect(vimRows).toBeVisible();
    await expect(dialog).toContainText("Leave the editor from Normal mode");
    await page.keyboard.press("Escape");

    // Back to Learner: the keys go, the stored switch stays for a later Developer.
    await choose(page, "Learner");
    await expect(editor(page)).not.toHaveAttribute("data-vim");
    await expect(status(page)).toBeHidden();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("codeeditor:settings") ?? "{}").vimMode)).toBe(true);
    await page.locator("#shortcuts-button").click();
    await expect(dialog).toBeVisible();
    await expect(vimRows).toHaveCount(0);
    await page.keyboard.press("Escape");
    await choose(page, "Developer");
    await expect(editor(page)).toHaveAttribute("data-vim", "normal");
  });
});

async function serviceWorkerActive(page: Page) {
  await expect
    .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state ?? "none"), { timeout: 120_000 })
    .toBe("activated");
}

async function goOffline(page: Page, context: BrowserContext) {
  await page.waitForLoadState("networkidle");
  await context.setOffline(true);
  await reloadApp(page);
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), "page controlled by the service worker").toBe(true);
}

// 1024 px: the flowchart is a console tab there, not drawn (its parser files, which no visit here
// has kept, would be asked for offline: offline.spec.ts FLOWCHART_OFFLINE).
test("offline, the Vim keys load from the service worker's copy", async ({ page, context }) => {
  await setUp(page, 1024);
  await page.evaluate(() => document.dispatchEvent(new CustomEvent("codeeditor:offline-wanted")));
  await serviceWorkerActive(page);
  await goOffline(page, context);
  await content(page).click();
  await vimOn(page);
  await expect(status(page)).toHaveText("Vim mode: NORMAL");
  await page.keyboard.press("i");
  await expect(status(page)).toHaveText("Vim mode: INSERT");
});
