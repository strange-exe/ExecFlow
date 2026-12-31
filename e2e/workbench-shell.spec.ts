// Workbench Pro, stage S2 "Shell" (.claude/design/redesign5/a/design.md, "Layout changes against
// today" items 1-8), with Flow Board's change from 1100 px (redesign 7, S1: the code board, the code
// over its console, beside the chart board, in place of the console beside the code), the
// activity rail, the breadcrumb top bar that hides Capture and the runtime state with no file and
// shows Run disabled, the empty workspace's one primary action over a ruled list, and the phone's
// bottom view bar. Every keyboard path is driven with the keyboard. Flow Board S2 (from 1100 px:
// no rail, Run on the run strip, Files a popover) is e2e/flow-board.spec.ts's; the rail is checked
// under 1100 px here.
import type { Page } from "@playwright/test";
import { expect, importFiles, openApp, openFromTree, openIn, reloadApp, run, showPanel, test, tolerating, treeItem, waitReady } from "./helpers";
import { contrast, type RGB } from "./pixels";

test.use({ serviceWorkers: "block" });
test.setTimeout(90_000);

const box = async (page: Page, sel: string) => (await page.locator(sel).boundingBox())!;
const FAILS = [{ name: "main.py", text: "print(1)\nprint(1 / 0)\n" }];
/**
 * A shown x-axis splitter in the work area: Workbench Pro's was beside the code; from 1100 px the
 * layout fix (2026-11-02) has the one between the boards (and the output's own, beside the code).
 */
const xSplit = (page: Page) => page.locator('.center > [role=separator][aria-orientation="vertical"]').filter({ visible: true });
/** The console's y-axis splitter (under the code at every desktop width since Flow Board). */
const ySplit = (page: Page) => page.locator('.center > [role=separator][aria-orientation="horizontal"]');

async function withRun(page: Page) {
  await openApp(page);
  await importFiles(page, FAILS);
  await openFromTree(page, "main.py");
  const r = await run(page);
  expect(r.status, r.output).toBe("error");
}

/** The action colour, resolved the way a computed background is. */
const actionColour = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--action)";
    document.body.append(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  });

test.describe("desktop", () => {
  test.beforeEach(({ page }) => page.setViewportSize({ width: 1440, height: 900 }));

  for (const scheme of ["light", "dark"] as const) {
    test(`(${scheme}) the file list is 224 px, and its selected row shows: a fill a step off the list's ground and an edge 3:1 on it`, async ({ page }) => {
      await openIn(page, "/", scheme);
      await waitReady(page);
      await importFiles(page, [{ name: "a.py", text: "print(1)\n" }, { name: "b.py", text: "print(2)\n" }]);
      await openFromTree(page, "a.py");
      expect(Math.round((await box(page, "#sidebar")).width), "the mock's 224 px").toBe(224);
      await treeItem(page, "b.py").focus();
      await page.keyboard.press("ArrowUp");
      await expect(treeItem(page, "a.py")).toHaveAttribute("aria-selected", "true");
      await page.mouse.move(1400, 880);
      const read = await page.evaluate(() => {
        const row = document.querySelector<HTMLElement>('.tree [role=treeitem][aria-selected="true"] > .tree-row')!;
        const probe = document.createElement("span");
        probe.style.color = "var(--text)";
        document.body.append(probe);
        const text = getComputedStyle(probe).color;
        probe.remove();
        return { fill: getComputedStyle(row).backgroundColor, ground: getComputedStyle(document.querySelector("#sidebar")!).backgroundColor, image: getComputedStyle(row).backgroundImage, text };
      });
      // A color-mix() fill computes as color(srgb r g b) with 0-1 channels; rgb() has 0-255 ones.
      const rgb = (c: string) => (c.match(/\d*\.?\d+/g) ?? []).slice(0, 3).map((n) => Number(n) * (c.startsWith("color(srgb") ? 255 : 1)) as RGB;
      expect(contrast(rgb(read.fill), rgb(read.ground)), `fill ${read.fill} on ${read.ground}`).toBeGreaterThanOrEqual(1.12);
      expect(read.image, "the edge is the text colour").toContain(read.text);
      expect(contrast(rgb(read.text), rgb(read.fill)), "the edge on the fill").toBeGreaterThanOrEqual(3);
      expect(contrast(rgb(read.text), rgb(read.ground)), "the edge on the list").toBeGreaterThanOrEqual(3);
    });
  }

  test("from 1100 px the code board (the code over its console) and the chart board stand side by side, equal; the console's y-axis splitter resizes it from the keyboard and remembers the size", async ({ page }) => {
    await withRun(page);
    // Flow Board (redesign 7, S1): the console docks under the code, as under 1100 px; the one x-axis
    // splitter is the boards' (the layout fix; e2e/board-layout.spec.ts).
    await expect(xSplit(page)).toHaveCount(1);
    await expect(xSplit(page)).toHaveAccessibleName("Resize the flowchart");
    const split = ySplit(page);
    await expect(split).toBeVisible();
    await expect(split).toHaveAttribute("aria-controls", "panel");
    await expect(split).toHaveAccessibleName("Resize the output panel");
    const code = await box(page, "#editor-area");
    const con = await box(page, "#panel");
    const chart = await box(page, "#chart-board");
    expect(con.y, "the console is under the code").toBeGreaterThanOrEqual(code.y + code.height);
    expect(Math.abs(con.x - code.x), "one column").toBeLessThan(2);
    expect(chart.x, "the chart board is right of the code board").toBeGreaterThan(code.x + code.width + 8);
    // Workbench (2026-11-18): flush panes, no board edge around the code and its console.
    expect(Math.abs(chart.y - code.y), "the panes share a top edge").toBeLessThan(1);
    expect(Math.abs(chart.y + chart.height - (con.y + con.height)), "and a bottom edge").toBeLessThan(1);
    expect(Math.abs(chart.width - code.width), "two equal panes").toBeLessThan(1);
    // The value is the console's share of the height, in percent, between its min and max.
    const value = async () => Number(await split.getAttribute("aria-valuenow"));
    expect(await split.getAttribute("aria-valuemin")).toBe("15");
    expect(await split.getAttribute("aria-valuemax")).toBe("80");
    const start = await value();
    expect(start).toBe(35);
    // ArrowUp moves the bar up: the console grows; ArrowDown gives the height back.
    await split.focus();
    await page.keyboard.press("ArrowUp");
    expect(await value()).toBe(start + 5);
    expect((await box(page, "#panel")).height, "the console is taller").toBeGreaterThan(con.height + 10);
    await page.keyboard.press("ArrowDown");
    expect(await value()).toBe(start);
    await page.keyboard.press("Home");
    expect(await value()).toBe(15);
    await page.keyboard.press("End");
    expect(await value()).toBe(80);
    await page.keyboard.press("Enter");
    expect(await value(), "Enter restores the default").toBe(35);
    await page.keyboard.press("ArrowUp");
    // The size is kept on this device.
    await reloadApp(page);
    await openFromTree(page, "main.py");
    await showPanel(page, "output");
    await expect(ySplit(page)).toHaveAttribute("aria-valuenow", "40");
  });

  test("under 1100 px the console docks under the code with the y-axis splitter, the chart board goes and the chart is the console's tab again", async ({ page }) => {
    await withRun(page);
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(xSplit(page)).toHaveCount(0);
    await expect(ySplit(page)).toBeVisible();
    const code = await box(page, "#editor-area");
    const con = await box(page, "#panel");
    expect(con.y, "the console is under the code").toBeGreaterThanOrEqual(code.y + code.height);
    await expect(page.locator("#chart-board")).toBeHidden();
    await expect(page.locator("#ptab-flowchart")).toBeVisible();
    await expect(page.locator("#panel > #panel-flowchart")).toHaveAttribute("role", "tabpanel");
  });

  test("the activity rail holds Files, Search, Source control, Flowchart and New file, with Shortcuts and Settings at its foot; Files hides and shows the file list", async ({ page }) => {
    // At 1000 px; from 1100 px the rail keeps its actions and Shortcuts and Settings move to the top
    // bar as words (flow-board.spec.ts).
    await page.setViewportSize({ width: 1000, height: 800 });
    await openApp(page);
    await importFiles(page, FAILS);
    const rail = page.getByRole("navigation", { name: "Activity" });
    await expect(rail).toBeVisible();
    const names = await rail.getByRole("button").evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.trim()));
    // Workbench (2026-11-18): Source control joins the rail (the mock), opening the GitHub status.
    expect(names).toEqual(["Files", "Search", "Source control", "Flowchart", "New file", "Shortcuts", "Settings"]);
    const r = await box(page, ".rail");
    // The Lightbox (2026-12-31): the rail floats 9 px in from the window's edge.
    expect(Math.round(r.x)).toBe(9);
    expect(Math.round(r.width)).toBe(64);
    // Shortcuts and Settings sit at the rail's foot.
    const settings = await box(page, "#settings-button");
    expect(settings.y + settings.height).toBeGreaterThan(800 - 80);
    // The file list sits beside the rail, and the About link stays in its foot.
    const side = await box(page, "#sidebar");
    expect(side.x).toBeGreaterThanOrEqual(r.x + r.width - 1);
    await expect(page.locator(".sidebar-foot a[href='/about']")).toBeVisible();
    // Files hides the list (the work area takes its room) and shows it again, with the keyboard.
    const files = rail.getByRole("button", { name: "Files" });
    await expect(files).toHaveAttribute("aria-expanded", "true");
    await files.focus();
    await page.keyboard.press("Enter");
    await expect(files).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#sidebar")).toBeHidden();
    expect((await box(page, ".topbar")).x).toBeLessThan(r.x + r.width + 2);
    await page.keyboard.press("Enter");
    await expect(page.locator("#sidebar")).toBeVisible();
    await expect(files).toHaveAttribute("aria-expanded", "true");
  });

  test("a failed run's header: the exit with an icon, one error chip that opens the line, and the help inset, with no red band", async ({ page }) => {
    await withRun(page);
    const header = page.locator("#runlog");
    await expect(header).toHaveAttribute("data-failed", "");
    // No band: the header's ground is the console's, not the error band.
    const band = await header.evaluate((el) => getComputedStyle(el, "::before").content);
    expect(band === "none" || band === "normal").toBe(true);
    expect(await header.evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe("0px");
    const chip = page.locator("#run-exception");
    await expect(chip).toContainText("ZeroDivisionError");
    await expect(chip).toContainText("main.py, line 2");
    // The chip takes its own line, as wide as the header's content.
    const h = await box(page, "#runlog");
    const c = await box(page, "#run-exception");
    expect(c.width).toBeGreaterThan(h.width * 0.8);
    const help = page.locator("#runlog > .err-help");
    await expect(help).toBeVisible();
    expect(await help.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
    await chip.click();
    await expect(page.locator(".cm-activeLine")).toContainText("print(1 / 0)");
  });

  test("the panel tabs are a segmented control with full screen and hide at the head's end; Input, Restart and Clear show on Output only", async ({ page }) => {
    // Under 1100 px: from there the console has no tabs (its head names what it shows, and the run
    // strip's count opens the problems: e2e/board-layout.spec.ts).
    await withRun(page);
    await page.setViewportSize({ width: 1000, height: 800 });
    const head = page.locator("#panel .panel-bar");
    await expect(head.locator('[role=tablist][aria-label="Panel"]')).toBeVisible();
    // Full screen, then hide, end the head.
    const max = await box(page, "#panel-max");
    const hide = await box(page, "#panel-toggle");
    const bar = await box(page, "#panel .panel-bar");
    expect(max.x).toBeLessThan(hide.x);
    expect(bar.x + bar.width - (hide.x + hide.width)).toBeLessThan(16);
    await expect(page.locator("#clear-output")).toBeVisible();
    await page.locator("#ptab-problems").click();
    await expect(page.locator("#clear-output")).toBeHidden();
    await expect(page.locator("#input-toggle")).toBeHidden();
    await page.locator("#ptab-output").click();
    await expect(page.locator("#input-toggle")).toBeVisible();
  });
});

// Found in S3's review shots: with a C file open before the compiler's one-time download, the
// runtime's words ("C/C++ needs a one-time download") kept the top bar's end at its full width, so
// the page scrolled sideways (146 px at 900, 7 px at 1100) and Run was cut off at the right edge.
// From 1100 px (Workbench, 2026-11-18) Run is on the run strip at the code's foot and the runtime
// state is a fact in the status bar, held to the same rules.
// Since 0.33.3 the download starts by itself when a C file opens; those words come back when it
// fails, so the pack is refused here to hold them.
test.describe("the top bar (from 1100 px the run strip) with a long runtime state", () => {
  test.use(
    tolerating(
      /^HTTP 503: http:\/\/127\.0\.0\.1:\d+\/clang\/[^/]+\/llvm\.core\.wasm\.gz$/,
      /^Failed to load resource: the server responded with a status of 503( \(.*\))?$/,
    ),
  );
  for (const width of [900, 1000, 1099, 1100, 1279, 1280, 1366, 1440]) {
    test(`${width} px: the page never scrolls sideways and Run stays whole; the words stay in the name`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.route("**/clang/*/llvm.core.wasm.gz", (route) => route.fulfill({ status: 503, body: "busy" }));
      await openApp(page);
      await importFiles(page, [{ name: "main.c", text: "int main(void) {\n    return 0;\n}\n" }]);
      await openFromTree(page, "main.c");
      const runtime = page.locator(width >= 1100 ? ".workbench > .statusbar > #status-runtime" : ".topbar #status-runtime");
      await expect(runtime).toHaveAttribute("data-state", "absent", { timeout: 30_000 });
      await expect(runtime).toContainText("C/C++ needs a one-time download");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      const run = await box(page, "#run-button");
      expect(run.x + run.width, "Run inside the window").toBeLessThanOrEqual(width + 0.5);
      // Shortened on screen, the full words are still its text and its tooltip.
      await expect(runtime).toHaveAttribute("title", "C/C++ needs a one-time download");
    });
  }
});

test.describe("an empty workspace", () => {
  test.beforeEach(({ page }) => page.setViewportSize({ width: 1440, height: 900 }));

  test("one blue New file over a ruled list; Capture and the runtime state hidden; Run shown but disabled until a file is open", async ({ page }) => {
    await openApp(page);
    const empty = page.locator("#editor-empty");
    const primary = empty.getByRole("button", { name: "New file" });
    await expect(primary).toBeVisible();
    await page.mouse.move(4, 4);
    expect(await primary.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await actionColour(page));
    // The other ways in, in order, as one ruled list (not cards).
    const list = empty.getByRole("list", { name: "Other ways to start" });
    await expect(list.getByRole("button")).toHaveText([/^New from example/, /^Import files/, /^Import a folder/, /^Connect GitHub/]);
    // No file: no Capture, no runtime state, and Run disabled (still named Run, still reachable).
    await expect(page.locator("#snippet-button")).toBeHidden();
    await expect(page.locator("#status-runtime")).toBeHidden();
    const runButton = page.locator("#run-button");
    await expect(runButton).toBeVisible();
    await expect(runButton).toHaveAttribute("aria-disabled", "true");
    await expect(runButton).toHaveAccessibleName(/^Run/);
    expect(await runButton.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(await actionColour(page));
    // The breadcrumb names the workspace alone.
    await expect(page.locator(".crumb")).toHaveText("Workspace", { useInnerText: true });
    // New file starts a name in the tree, from the keyboard.
    await primary.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".tree-input")).toBeFocused();
    await page.keyboard.type("hello.py");
    await page.keyboard.press("Enter");
    await expect(runButton).not.toHaveAttribute("aria-disabled", "true");
    await expect(page.locator("#snippet-button")).toBeVisible();
    await expect(page.locator(".crumb")).toHaveText(/Workspace\s*\/\s*hello\.py/);
  });
});

test.describe("phones", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  // Stage 4 (editor option A's phone mock): the views are the dock's tabs at the foot (they were a
  // segment under the top bar), Output among them in place of "All output", Run a 52 px floating
  // action (it was 48 px in the dock's strip), the problems count in the run row.
  test("the dock (Code, Flowchart, Output) at the foot, Run floating over the board, Files the file's name", async ({ page }) => {
    await withRun(page);
    const bar = page.getByRole("navigation", { name: "Views" });
    await expect(bar).toBeVisible();
    const [top, b, status] = [await box(page, ".topbar"), await box(page, ".view-bar"), await box(page, ".statusbar")];
    expect(Math.round(top.height), "the top bar").toBe(56);
    expect(Math.abs(b.y + b.height - status.y), "the dock sits on the status bar's line").toBeLessThanOrEqual(1);
    const items = bar.getByRole("tab");
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toHaveAccessibleName("Code");
    await expect(items.nth(1)).toHaveAccessibleName("Flowchart");
    await expect(items.nth(2)).toHaveAccessibleName(/^Output 1 \(1 error/);
    for (const el of await items.all()) expect(Math.round((await el.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
    expect(Math.round((await box(page, "#run-button")).height)).toBe(52);
    const all = page.locator("#dock-toggle");
    await all.click();
    await expect(all).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#console")).toBeVisible();
    // The console's own tabs then show, moved with the arrow keys.
    await page.locator("#ptab-output").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("#ptab-problems")).toBeFocused();
    await expect(page.locator("#ptab-problems")).toHaveAttribute("aria-selected", "true");
    await page.locator("#view-code").click();
    await expect(all).toHaveAttribute("aria-selected", "false");
    // Files (the file's name in the top bar) opens the drawer and closes it again.
    const files = page.locator(".topbar .drawer-toggle");
    await expect(files).toHaveAccessibleName(/^Files: /);
    await files.click();
    await expect(files).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#sidebar")).toBeInViewport();
    // The top bar stays above the drawer: Files closes it.
    await files.click();
    await expect(files).toHaveAttribute("aria-expanded", "false");
    // The About link is in the status bar here.
    await expect(page.locator(".statusbar a[href='/about']")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
});
