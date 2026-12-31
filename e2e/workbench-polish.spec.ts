// Workbench polish (the Lightbox redesign, 2026-12): controls that change their words keep their
// width, the phone's floating Run never sits on the empty state's last links, and counts use
// figures of one width so a badge doesn't shift as its number changes.
import { expect, importFiles, openApp, openFromTree, test } from "./helpers";

test.use({ serviceWorkers: "block" });
test.setTimeout(90_000);

test.describe("1440 px", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Run and Stop are one width, so the controls after it don't move when a run starts", async ({ page }) => {
    await openApp(page);
    await importFiles(page, [{ name: "loop.py", text: "while True:\n    pass\n" }]);
    await openFromTree(page, "loop.py");
    await expect(page.locator("#app")).toHaveAttribute("data-runnable", "true");
    const runBtn = page.locator("#run-button");
    const next = page.locator(".run-tools").first();
    const before = { run: (await runBtn.boundingBox())!, next: (await next.boundingBox())! };
    await runBtn.click();
    await expect(runBtn).toHaveAttribute("data-running", "true", { timeout: 45_000 });
    await expect(runBtn).toHaveAccessibleName(/Stop/);
    const during = { run: (await runBtn.boundingBox())!, next: (await next.boundingBox())! };
    expect(Math.abs(during.run.width - before.run.width), "Run and Stop widths").toBeLessThan(0.5);
    expect(Math.abs(during.next.x - before.next.x), "the next control stays put").toBeLessThan(0.5);
    await page.keyboard.press("Control+.");
    await expect(runBtn).toHaveAttribute("data-running", "false", { timeout: 30_000 });
  });

  test("the badge counts use figures of one width", async ({ page }) => {
    await openApp(page);
    const counts = await page.locator(".count").evaluateAll((els) => els.map((e) => getComputedStyle(e).fontVariantNumeric));
    expect(counts.length).toBeGreaterThan(0);
    for (const v of counts) expect(v).toContain("tabular-nums");
  });
});

test.describe("390 px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("scrolled to its end, the empty workspace's last links are clear of the floating Run", async ({ page }) => {
    await openApp(page);
    const empty = page.locator('.empty-state[data-empty="workspace"]');
    await expect(empty).toBeVisible();
    await page.locator(".editor-empty").evaluate((e) => e.scrollTo(0, e.scrollHeight));
    const runBox = (await page.locator("#run-button").boundingBox())!;
    const links = await empty.locator("a").all();
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      const b = await link.boundingBox();
      if (!b) continue;
      const overlaps = b.x < runBox.x + runBox.width && runBox.x < b.x + b.width && b.y < runBox.y + runBox.height && runBox.y < b.y + b.height;
      expect(overlaps, `${await link.textContent()} under Run`).toBe(false);
    }
  });
});
