// The split editor (Developer profile; src/ui/split-view.ts and src/editor/split-pane.ts, a lazy
// chunk): two panes side by side, the same file in step with one undo history, two files each with
// their own state, and "the open file" (Run, the tabs) being the focused pane's. A Learner gets
// nothing new: no button, no command, no chunk. Phones never split; a code area too narrow for two
// panes says why, and a split that loses its room closes by itself, keeping every edit.
import { AxeBuilder } from "./helpers";
import type { Locator, Page } from "@playwright/test";
import { expect, importFiles, openApp, openFromTree, reloadApp, run, settled, test } from "./helpers";

const MOD = process.platform === "darwin" ? "Meta" : "Control";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const FILES = [
  { name: "a.py", text: 'print("from a")\n' },
  { name: "b.py", text: 'print("from b")\n' },
];

const pane = (page: Page, n: 1 | 2) => page.locator(`#editor-pane-${n}`);
const code = (page: Page, n: 1 | 2) => pane(page, n).locator(".cm-content");
const textOf = (el: Locator) => el.evaluate((e) => (e as HTMLElement).innerText);
const divider = (page: Page) => page.getByRole("separator", { name: "Resize the editor panes" });

/** Counts app chunks fetched, and those that are the split editor's (its divider's name is in it). */
function chunks(page: Page) {
  const reads: Promise<boolean>[] = [];
  page.on("response", (r) => {
    if (!/^\/assets\/[^/]+\.js$/.test(new URL(r.url()).pathname) || r.status() !== 200) return;
    reads.push(r.body().then((b) => b.toString("utf8").includes("Resize the editor panes"), () => false));
  });
  return { count: () => reads.length, split: async () => (await Promise.all(reads)).filter(Boolean).length };
}

/** Runs a palette command by its words. Returns false when it isn't offered. */
async function command(page: Page, words: string, id: string): Promise<boolean> {
  await page.locator("#palette-button").click();
  const input = page.locator("#palette-input");
  await expect(input).toBeFocused();
  await input.fill(`>${words}`);
  await expect(page.locator("dialog#palette")).toHaveAttribute("data-state", "ready");
  const option = page.locator(`#palette-list [data-command="${id}"]`);
  if ((await option.count()) === 0) {
    await page.keyboard.press("Escape");
    return false;
  }
  await option.click();
  return true;
}

async function developer(page: Page, width = 1440, extra: Record<string, unknown> = {}) {
  await page.setViewportSize({ width, height: 900 });
  await openApp(page);
  await page.evaluate((x) => localStorage.setItem("codeeditor:settings", JSON.stringify({ profile: "developer", ...x })), extra);
  await reloadApp(page);
  await importFiles(page, FILES);
  await openFromTree(page, "b.py");
  await openFromTree(page, "a.py");
}

async function split(page: Page) {
  expect(await command(page, "Split editor", "split")).toBe(true);
  await expect(pane(page, 2).locator(".cm-editor")).toBeVisible();
  await expect(pane(page, 1)).toHaveAttribute("data-editing", "true");
}

test.describe("the split editor", () => {
  test.use({ serviceWorkers: "block" });

  test("a Learner has nothing new: no button, no command, no chunk", async ({ page }) => {
    const loaded = chunks(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page);
    await importFiles(page, FILES);
    await openFromTree(page, "a.py");
    await expect(page.locator("#split-toggle")).toBeHidden();
    expect(await command(page, "Split editor", "split"), "the palette offers no split").toBe(false);
    await expect(page.locator("#editor-pane-1")).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await loaded.split(), "split chunks fetched").toBe(0);
    expect(loaded.count(), "the check saw the app's chunks").toBeGreaterThan(0);
  });

  test("splits into two labelled panes with a keyboard and pointer divider, kept for the session", async ({ page }) => {
    const loaded = chunks(page);
    await developer(page);
    expect(await loaded.split(), "nothing fetched before the command").toBe(0);
    // The chart board hidden: the code board is wide, so the divider has room to move.
    expect(await command(page, "Hide the flowchart", "chart-board")).toBe(true);
    await split(page);
    expect(await loaded.split()).toBe(1);
    await expect(page.getByRole("region", { name: "Left pane: a.py, editing" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Right pane: a.py" })).toBeVisible();
    await expect(pane(page, 1).getByText("Editing", { exact: true })).toBeVisible();
    await expect(pane(page, 2).getByText("Editing", { exact: true })).toBeHidden();
    await expect(page.locator("#split-toggle")).toHaveAttribute("aria-pressed", "true");

    const sep = divider(page);
    await expect(sep).toHaveAttribute("aria-orientation", "vertical");
    await expect(sep).toHaveAttribute("aria-valuenow", "50");
    await sep.focus();
    await page.keyboard.press("ArrowRight");
    await expect(sep).toHaveAttribute("aria-valuenow", "52");
    // Home goes to the least the divider allows. That least follows the code area's width, which
    // can still be growing while the flowchart's board closes (CI run 52918018429 read 46 here, then
    // the divider settled at 23), so it is read with the value, never once beforehand.
    await page.keyboard.press("Home");
    await expect
      .poll(async () => {
        const [now, least] = await Promise.all([sep.getAttribute("aria-valuenow"), sep.getAttribute("aria-valuemin")]);
        return Number(least) > 0 && now === least;
      })
      .toBe(true);
    // No pane gets narrower than 260 px at its least.
    expect((await pane(page, 1).boundingBox())!.width).toBeGreaterThanOrEqual(259);
    await page.keyboard.press("Enter");
    await expect(sep).toHaveAttribute("aria-valuenow", "50");
    // Dragging: to a point 40% across the panes.
    const host = (await page.locator("#editor-host").boundingBox())!;
    const bar = (await sep.boundingBox())!;
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
    await page.mouse.down();
    await page.mouse.move(host.x + host.width * 0.4, bar.y + bar.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect(sep).toHaveAttribute("aria-valuenow", "40");

    await settled(page);
    const axe = await new AxeBuilder({ page }).include("#editor-area").withTags(AXE_TAGS).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

    // The ratio is kept for the tab's session: split again after a reload.
    await reloadApp(page);
    await expect(pane(page, 1)).toHaveCount(0);
    await split(page);
    await expect(divider(page)).toHaveAttribute("aria-valuenow", "40");
    // Close split: one editor again, with the file.
    expect(await command(page, "Close split", "close-split")).toBe(true);
    await expect(pane(page, 1)).toHaveCount(0);
    await expect(page.locator("#editor-host .cm-editor")).toHaveCount(1);
    await expect(page.locator("#split-toggle")).toHaveAttribute("aria-pressed", "false");
  });

  test("the same file on both sides: edits show on the other side, one undo history, nothing lost or doubled", async ({ page }) => {
    await developer(page);
    await split(page);
    await code(page, 1).click();
    await page.keyboard.press(`${MOD}+End`);
    await page.keyboard.type("# left ");
    await expect.poll(() => textOf(code(page, 2))).toContain("# left ");
    // The right side gets the focus, and with it the editor: "Editing" moves, in words.
    await code(page, 2).click();
    await expect(pane(page, 2)).toHaveAttribute("data-editing", "true");
    await expect(page.getByRole("region", { name: "Right pane: a.py, editing" })).toBeVisible();
    await expect(pane(page, 1).getByText("Editing", { exact: true })).toBeHidden();
    await page.keyboard.press(`${MOD}+End`);
    // Fast typing on one side while the other shows the same file.
    const fast = "right 0123456789 abcdefghij 0123456789";
    await page.keyboard.type(fast, { delay: 0 });
    const both = `# left ${fast}`;
    await expect.poll(() => textOf(code(page, 1))).toContain(both);
    expect(await textOf(code(page, 2))).toContain(both);
    // One history: undo from the right side goes back through what was typed on the left too.
    for (let i = 0; i < 12 && (await textOf(code(page, 2))).includes("#"); i++) await page.keyboard.press(`${MOD}+z`);
    await expect.poll(() => textOf(code(page, 1))).not.toContain("#");
    expect(await textOf(code(page, 2))).not.toContain("#");
    await code(page, 1).click();
    await page.keyboard.press(`${MOD}+y`);
    await expect.poll(() => textOf(code(page, 2))).toContain("#");
    // Close the split mid-edit: type, close at once, and the text is all there exactly once.
    await code(page, 2).click();
    await page.keyboard.press(`${MOD}+End`);
    await page.keyboard.type(" end", { delay: 0 });
    expect(await command(page, "Close split", "close-split")).toBe(true);
    const one = page.locator("#editor-host .cm-content");
    const kept = await textOf(one);
    expect(kept).toContain(" end");
    expect(kept.split("# left").length).toBe(2);
    // Autosave saw it: the stored file reads the same after a reload.
    await expect(page.locator('.tab[data-active="true"]')).toHaveAttribute("data-dirty", "false");
    await reloadApp(page);
    await expect.poll(() => textOf(page.locator(".cm-content"))).toBe(kept);
  });

  test("two files: each keeps its own state, and Run and the tabs act on the focused side's file", async ({ page }) => {
    test.setTimeout(240_000);
    await developer(page);
    await split(page);
    // A tab chosen with the right side focused opens there.
    await code(page, 2).click();
    await page.locator('.tabs [role=tab][title="b.py"]').click();
    await expect(page.getByRole("region", { name: "Right pane: b.py, editing" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Left pane: a.py" })).toBeVisible();
    await expect(code(page, 2)).toHaveAttribute("aria-label", "Code editor, b.py");
    await expect(code(page, 1)).toHaveAttribute("aria-label", "Code editor, a.py");
    const result = await run(page, { timeout: 180_000 });
    expect(result.output).toContain("from b");
    // The other side, by the palette's command: the editor moves, and Run follows it.
    expect(await command(page, "Move focus to the other side", "split-focus")).toBe(true);
    await expect(pane(page, 1)).toHaveAttribute("data-editing", "true");
    await expect(code(page, 1)).toBeFocused();
    await expect(page.locator('.tabs [role=tab][title="a.py"]')).toHaveAttribute("aria-selected", "true");
    const again = await run(page, { timeout: 120_000 });
    expect(again.output).toContain("from a");
    // Typing in a.py (Run took the focus) leaves b.py as it was.
    await code(page, 1).click();
    await expect(pane(page, 1)).toHaveAttribute("data-editing", "true");
    await page.keyboard.press(`${MOD}+End`);
    await page.keyboard.type("# only a");
    await expect.poll(() => textOf(code(page, 1))).toContain("# only a");
    expect(await textOf(code(page, 2))).not.toContain("# only a");
  });

  test("a run's error marks show on both sides of the same file", async ({ page }) => {
    test.setTimeout(240_000);
    await developer(page);
    await split(page);
    await code(page, 1).click();
    await page.keyboard.press(`${MOD}+End`);
    await page.keyboard.insertText("x = 1 / 0\n");
    await run(page, { timeout: 180_000 });
    await expect(pane(page, 1).locator(".cm-lintRange-error")).not.toHaveCount(0);
    await expect(pane(page, 2).locator(".cm-lintRange-error")).not.toHaveCount(0);
  });

  test("not on a phone, a too-narrow code area says why, and a split that loses its room closes keeping the edits", async ({ page }) => {
    // 1100 px with the chart board beside the code: the code board is too narrow, and it says so.
    await developer(page, 1100);
    expect(await command(page, "Split editor", "split")).toBe(true);
    await expect(page.locator(".notice")).toContainText("The split editor needs 528 px for the code");
    await expect(pane(page, 1)).toHaveCount(0);
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(page.locator("#app")).toHaveAttribute("data-narrow", "true");
    expect(await command(page, "Split editor", "split"), "no split on a phone-wide window").toBe(false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await split(page);
    await code(page, 2).click();
    await page.keyboard.press(`${MOD}+End`);
    await page.keyboard.type("# kept");
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(pane(page, 1)).toHaveCount(0);
    await expect(page.locator(".notice")).toContainText("The split editor closed");
    await expect.poll(() => textOf(page.locator(".cm-content"))).toContain("# kept");
  });

  test("the Vim keys work in whichever pane has the focus, with the one undo history", async ({ page }) => {
    await developer(page, 1440, { vimMode: true });
    await expect(page.locator("#editor-host .cm-editor")).toHaveAttribute("data-vim", "normal");
    await split(page);
    await code(page, 2).click();
    await expect(pane(page, 2).locator(".cm-editor")).toHaveAttribute("data-vim", "normal");
    await expect(pane(page, 1).locator(".cm-editor")).not.toHaveAttribute("data-vim");
    await page.keyboard.press("G");
    await page.keyboard.press("o");
    await expect(pane(page, 2).locator(".cm-editor")).toHaveAttribute("data-vim", "insert");
    await page.keyboard.type("# vim ");
    await page.keyboard.press("Escape");
    await expect(pane(page, 2).locator(".cm-editor")).toHaveAttribute("data-vim", "normal");
    await expect.poll(() => textOf(code(page, 1))).toContain("# vim");
    await page.keyboard.press("u");
    await expect.poll(() => textOf(code(page, 1))).not.toContain("# vim");
    expect(await textOf(code(page, 2))).not.toContain("# vim");
  });
});
