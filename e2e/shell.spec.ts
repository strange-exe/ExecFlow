import type { Page } from "@playwright/test";
import { BADGE_LOOK, badgeWord } from "../src/core/file-badge";
import { expect, importFiles, openApp, openFromTree, setCode, showFiles, test, treeItem } from "./helpers";

// The Workbench Pro shell (S2, .claude/design/redesign5/a/design.md; built on 0.7.0's direction B):
// a full-height activity rail (Files, Search, Flowchart, New file; Shortcuts and Settings at its
// foot) and sidebar (workspace, the tree, a foot with sync and About), a top bar over the work
// column only (breadcrumb from the workspace, "Search or run a command", the runtime state,
// Capture, Run with its key), the code card and the console card, the language and Ln/Col in the
// code card's foot. e2e/workbench-shell.spec.ts has the side-by-side console and the phone's view bar.
// Workbench (stage 2, 2026-11-18): from 900 px the top bar spans the window, over the rail and the
// sidebar. From 1100 px Run is on the run strip and the top bar's end holds quiet words: that shell
// is e2e/flow-board.spec.ts's, so this one is checked at 1000 x 800.
test.use({ serviceWorkers: "block" });
const H = 800;

const box = async (page: Page, sel: string) => (await page.locator(sel).boundingBox())!;

/** The WCAG contrast ratio of two computed rgb() colours. */
function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = (c.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
      const s = Number(v) / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const C_FILE = "int even(int n){\n    return n % 2 == 0;\n}\n\nint main(void){\n    int total = even(4) + even(5) + even(6) + even(7);\n    return total;\n}\n";

async function withFiles(page: Page) {
  await openApp(page);
  await importFiles(page, [
    { name: "main.c", text: C_FILE },
    { name: "util.cpp", text: "int f() { return 1; }\n" },
    { name: "calc.py", text: "print(1)\n" },
    { name: "list.h", text: "int f(void);\n" },
    { name: "notes.txt", text: "todo\n" },
  ]);
  await openFromTree(page, "main.c");
}

test.describe("desktop", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 1280) < 900, "desktop layout");
  test.beforeEach(({ page }) => page.setViewportSize({ width: 1000, height: H }));

  test("the rail and the sidebar run from the top bar to the window's foot: the rail's actions, then the workspace, the tree, and a foot with sync and About", async ({ page }) => {
    await withFiles(page);
    // Workbench (2026-11-18): from 900 px the top bar spans the window, the rail and sidebar under it.
    // The Lightbox (2026-12-31): they float, a 9 px gap from the window's edge and from each other.
    const G = 9;
    const topH = Math.round((await box(page, ".topbar")).height);
    const rail = await box(page, ".rail");
    expect(Math.round(rail.y), "the rail starts a gap under the top bar").toBe(G + topH + G);
    expect(Math.round(rail.y + rail.height), "the rail ends a gap over the window's foot").toBe(H - G);
    const side = await box(page, "#sidebar");
    expect(Math.round(side.y), "the sidebar starts under the top bar").toBe(G + topH + G);
    expect(Math.round(side.y + side.height), "and ends with the rail").toBe(H - G);
    expect(side.x, "the sidebar is right of the rail").toBeGreaterThanOrEqual(rail.x + rail.width - 1);
    const sidebar = page.locator("#sidebar");
    // The workspace at the top: its name, and where it lives.
    await expect(sidebar.locator(".ws-switcher #ws-name")).toHaveText("Workspace");
    await expect(sidebar.locator(".ws-switcher .ws-owner")).toHaveText("On this computer");
    // The rail's actions, Search with its real key (announced, not drawn).
    const r = page.locator(".rail");
    await expect(r.getByRole("button", { name: /^Search/ })).toHaveAttribute("aria-keyshortcuts", "Control+P");
    await expect(r.getByRole("button", { name: /^Flowchart/ })).toBeVisible();
    await expect(r.getByRole("button", { name: /^New file/ })).toBeVisible();
    // Shortcuts and Settings at the rail's foot, its last two buttons, at the window's foot.
    await expect(page.locator(".rail-foot #shortcuts-button")).toBeVisible();
    await expect(page.locator(".rail-foot #settings-button")).toBeVisible();
    const settings = await box(page, "#settings-button");
    expect(H - (settings.y + settings.height)).toBeLessThan(24);
    // The foot: the sync status and About, at the sidebar's bottom edge.
    await expect(sidebar.locator(".sidebar-foot #sync-status")).toBeVisible();
    await expect(sidebar.locator(".sidebar-foot a#about-link[href='/about']")).toBeVisible();
    const foot = await box(page, ".sidebar-foot");
    expect(Math.round(foot.y + foot.height), "inside the pane's 1 px edge").toBe(H - G - 1);
    // The tree sits between the Files heading and the foot.
    const tree = await box(page, ".tree-host");
    expect(tree.y).toBeGreaterThan((await box(page, ".sidebar-head")).y);
    expect(tree.y + tree.height).toBeLessThanOrEqual(foot.y + 1);
  });

  test("the top bar spans the window: the mark, the breadcrumb from the workspace, the command field, the runtime state, Capture, then Run with its key", async ({ page }) => {
    await withFiles(page);
    const top = await box(page, ".topbar");
    // Workbench (2026-11-18): from 900 px the top bar is the window's first row, over the rail too,
    // the app's mark and wordmark first. The Lightbox (2026-12-31): it floats 9 px in from the edges.
    expect(Math.round(top.x), "the top bar starts a gap in from the window's edge").toBe(9);
    expect(Math.round(top.width), "and spans it").toBe(1000 - 2 * 9);
    expect((await box(page, ".topbar svg.brand-mark")).x).toBeLessThan((await box(page, ".topbar .crumb")).x);
    expect(Math.round(top.height), "56 px tall").toBe(56);
    await expect(page.locator(".topbar .crumb")).toHaveText(/^Workspace\s*\/\s*main\.c$/);
    const field = page.locator(".topbar #palette-button");
    await expect(field).toContainText("Search or run a command");
    await expect(field.locator(".keycap")).toHaveText("Ctrl P");
    await expect(field).toHaveAccessibleName(/^Search or run a command/);
    // The field sits in the middle of the bar (within 15% of its width).
    const f = await box(page, "#palette-button");
    expect(Math.abs(f.x + f.width / 2 - (top.x + top.width / 2))).toBeLessThan(top.width * 0.15);
    await expect(page.locator(".topbar #run-button")).toBeVisible();
    await expect(page.locator(".topbar #run-button .run-key")).toHaveText(/^Ctrl /);
    await expect(page.locator(".topbar #run-button")).toHaveAccessibleName("Run");
    await expect(page.locator(".topbar #snippet-button")).toContainText("Capture");
    await expect(page.locator(".topbar #status-runtime")).toBeVisible();
    // The runtime state, then Capture, then Run, which ends the bar.
    const runtime = await box(page, "#status-runtime");
    const capture = await box(page, "#snippet-button");
    const run = await box(page, "#run-button");
    expect(runtime.x).toBeLessThan(capture.x);
    expect(capture.x).toBeLessThan(run.x);
    expect(top.x + top.width - (run.x + run.width)).toBeLessThan(24);
    // The command field opens the palette, and Escape gives focus back to it.
    await field.click();
    await expect(page.locator("dialog#palette")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog#palette")).toBeHidden();
    await expect(field).toBeFocused();
  });

  test("Run keeps its states in the top bar: the one accent fill, outline while running or with nothing runnable", async ({ page }) => {
    await withFiles(page);
    const run = page.locator(".topbar #run-button");
    const fill = await run.evaluate((el) => getComputedStyle(el).backgroundColor);
    const action = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--action)";
      document.body.append(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    });
    expect(fill).toBe(action);
    // A text file has nothing to run: Run steps back to its outline, still enabled.
    await openFromTree(page, "notes.txt");
    await page.mouse.move(4, 4);
    await expect(run).toBeEnabled();
    expect(await run.evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
  });

  test("the rail's actions: Search opens the palette, Flowchart opens the console's Flowchart tab, New file starts a name in the tree", async ({ page }) => {
    await withFiles(page);
    const quick = page.locator(".rail");
    await quick.getByRole("button", { name: /^Search/ }).click();
    await expect(page.locator("dialog#palette")).toBeVisible();
    await page.keyboard.press("Escape");
    // Under 1100 px Flowchart opens the console's Flowchart tab (from 1100 px there is no rail: the
    // chart is on its own board, flow-board.spec.ts).
    await expect(page.locator("#panel #panel-flowchart")).toBeAttached();
    await quick.getByRole("button", { name: /^Flowchart/ }).click();
    await expect(page.locator("#ptab-flowchart")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#panel-flowchart")).toBeVisible();
    await quick.getByRole("button", { name: /^New file/ }).click();
    await expect(page.locator(".tree-input")).toBeFocused();
    await page.keyboard.press("Escape");
  });

  test("the status bar's facts: language and Ln/Col in the code card's foot, notices in the sidebar foot, Shortcuts in the rail", async ({ page }) => {
    await withFiles(page);
    await expect(page.locator(".statusbar")).toBeHidden();
    await expect(page.locator(".editor-foot #status-lang")).toHaveText("C");
    await expect(page.locator(".editor-foot #status-pos")).toHaveText(/^Ln \d+, Col \d+$/);
    // The foot ends the code card.
    const foot = await box(page, ".editor-foot");
    const card = await box(page, "#editor-area");
    expect(Math.abs(foot.y + foot.height - (card.y + card.height))).toBeLessThan(2);
    // A notice (the import's) shows in the sidebar foot, in its live region.
    await expect(page.locator(".sidebar-foot .notice-host .notice")).toBeAttached();
    await importFiles(page, [{ name: "more.py", text: "print(2)\n" }]);
    await expect(page.locator(".sidebar-foot .notice-host")).toContainText("Imported");
    await expect(page.locator(".sidebar-foot .notice-host")).toBeInViewport();
    await expect(page.locator(".rail-foot #shortcuts-button")).toBeVisible();
    await page.locator("#shortcuts-button").click();
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  });

  test("tree rows are 32 px, and each file's type is a text badge, not a colour", async ({ page }) => {
    await withFiles(page);
    // The words are the chosen look's (src/core/file-badge.ts BADGE_LOOK).
    const badge = (path: string) => treeItem(page, path).locator(":scope > .tree-row .file-badge");
    for (const path of ["main.c", "util.cpp", "calc.py", "list.h", "notes.txt"]) {
      // Drawn from data-word, not held as text (file-badge.ts): the row's text is its name alone.
      await expect(badge(path)).toHaveAttribute("data-word", badgeWord(path));
      await expect(badge(path)).toHaveText("");
      expect(await badge(path).evaluate((el) => getComputedStyle(el, "::after").content)).toContain(badgeWord(path));
      await expect(badge(path)).toHaveAttribute("data-look", BADGE_LOOK);
    }
    // The badge is decoration beside a name that already says the extension.
    await expect(badge("main.c")).toHaveAttribute("aria-hidden", "true");
    const row = await box(page, '.tree [data-path="main.c"] > .tree-row');
    expect(Math.round(row.height)).toBe(32);
  });

  test("the chosen tree row is lifted and ringed, with a location edge that keeps 3:1, on a folder too", async ({ page }) => {
    await withFiles(page);
    await page.locator("#new-folder").click();
    await page.keyboard.insertText("lab");
    await page.keyboard.press("Enter");
    await expect(treeItem(page, "lab")).toBeAttached();
    // A folder is chosen but never the open file: the chosen row's cue must stand on its own.
    await treeItem(page, "lab").locator(":scope > .tree-row").click();
    await expect(treeItem(page, "lab")).toHaveAttribute("aria-selected", "true");
    const look = await treeItem(page, "lab").locator(":scope > .tree-row").evaluate((el) => {
      const s = getComputedStyle(el);
      const color = (v: string) => {
        const probe = document.createElement("span");
        probe.style.color = `var(${v})`;
        document.body.append(probe);
        const c = getComputedStyle(probe).color;
        probe.remove();
        return c;
      };
      return { fill: s.backgroundColor, image: s.backgroundImage, shadow: s.boxShadow, raised: color("--surface-raised"), location: color("--location") };
    });
    expect(look.fill, "lifted to surface-raised").toBe(look.raised);
    expect(look.shadow, "an inset ring").toContain("inset");
    expect(look.image, "the location edge").toContain(look.location);
    expect(contrast(look.location, look.raised), `edge ${look.location} on the row ${look.raised}`).toBeGreaterThanOrEqual(3);
  });

  test("a selection hugs the text: a selected line's band ends where its text ends, not at the editor's edge", async ({ page }) => {
    await withFiles(page);
    await setCode(page, C_FILE);
    // Lines 1 to 3 selected from the start of line 1 to the end of line 3.
    await page.locator(".cm-line").first().click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+End");
    const content = await box(page, ".cm-content");
    const marks = page.locator(".ce-selection-layer .cm-selectionBackground");
    await expect.poll(() => marks.count()).toBeGreaterThanOrEqual(3);
    const line2 = await page.locator(".cm-line").nth(1).evaluate((el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      const rects = [...r.getClientRects()];
      return Math.max(...rects.map((x) => x.right));
    });
    const rights = await marks.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().right));
    for (const right of rights) expect(right, "no band runs to the editor's edge").toBeLessThan(content.x + content.width - 100);
    // Line 2's band ends at its text, plus at most a character for the line break.
    expect(Math.min(...rights.map((r) => Math.abs(r - line2)))).toBeLessThan(12);
    // CodeMirror's own full-width layer is not shown.
    await expect(page.locator(".cm-scroller > .cm-selectionLayer")).toBeHidden();
  });
});

test.describe("phones and zoom", () => {
  test("320 px wide and 200% zoom (720 x 450): nothing scrolls sideways, the shell keeps its parts", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await withFiles(page);
    for (const size of [{ width: 320, height: 640 }, { width: 720, height: 450 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      await expect(page.locator("#app")).toHaveAttribute("data-narrow", "true");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `no horizontal scroll at ${size.width} x ${size.height}`).toBeLessThanOrEqual(0);
      await expect(page.locator("#run-button")).toBeInViewport();
      // Files is the file's name in the top bar; the segment and the dock are on screen (option A).
      await expect(page.locator(".topbar .drawer-toggle")).toBeVisible();
      await expect(page.locator(".view-bar")).toBeInViewport();
      await expect(page.locator("#dock-toggle")).toBeInViewport();
      await showFiles(page);
      // The drawer has the workspace and the tree with its actions (the rail's are in the top bar
      // and the tree's head here).
      await expect(page.locator("#sidebar .ws-switcher")).toBeInViewport();
      await expect(page.locator("#sidebar #new-file")).toBeInViewport();
      await page.locator(".drawer-toggle").click();
    }
  });
});
