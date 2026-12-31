// Workbench Pro S3 (the Flowchart tab; .claude/design/redesign5/a/design.md item 6): the chart fitted
// to its card when it opens (the whole chart in view, never drawn larger than full size, never so
// small its words can't be read), one bar holding Function, Zoom out, Zoom in, Fit, Steps as text,
// Export and Full screen in one row, the shapes keeping their colours, a legend naming the shapes
// the chart uses, and the Output tab's tool row (Input, Restart Python, Clear) hidden on this tab.
import type { Locator, Page } from "@playwright/test";
import { chartOnBoard, expect, importFiles, isNarrow, openFromTree, openIn, showChart, test, waitReady } from "./helpers";

test.use({ serviceWorkers: "block" });
test.setTimeout(90_000);

/** The mockup's program: a loop, two decisions, input and output (redesign5/a/mock.html). */
const EVENS = [
  "#include <stdio.h>",
  "",
  "int main(void) {",
  "    int n;",
  '    scanf("%d", &n);',
  "    // print the even numbers up to n",
  "    for (int i = 1; i <= n; i++) {",
  "        if (i % 2 == 0) {",
  '            printf("%d is even", i);',
  "        }",
  "    }",
  "    return 0;",
  "}",
  "",
].join("\n");

/** A call and a step, no input or output: the legend leaves out the shapes it doesn't use. */
const CALLS = ["int square(int x) {", "    return x * x;", "}", "int main(void) {", "    int n = 3;", "    int s = square(n);", "    if (s > 4) n = 0;", "    return n;", "}", ""].join("\n");

/** Forty decisions in a row: too tall to fit whole at a readable size. */
const TALL = `int main(void) {\n    int x = 0;\n${Array.from({ length: 40 }, (_, i) => `    if (x == ${i}) x++;`).join("\n")}\n    return x;\n}\n`;

const view = (page: Page) => page.locator(".fc-view").first();
const bar = (page: Page) => page.locator(".fc-toolbar");
const stage = (page: Page) => page.locator(".fc-stage");
const chartSvg = (page: Page) => page.locator(".fc-stage svg");
const legend = (page: Page) => page.getByRole("list", { name: "Shapes" });
/** Phones fold the legend behind this button (owner, 2026-11-19). */
const keyButton = (page: Page) => page.locator("#fc-key");

async function chartFor(page: Page, files: { name: string; text: string }[], open: string, scheme: "light" | "dark" = "light") {
  await openIn(page, "/", scheme);
  await waitReady(page);
  await importFiles(page, files);
  await openFromTree(page, open);
  await showChart(page);
  await expect(view(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
}

/** The chart's scale on screen: its drawn width over its own (viewBox) width. */
const scale = (page: Page) =>
  chartSvg(page).evaluate((el) => el.getBoundingClientRect().width / (el as SVGSVGElement).viewBox.baseVal.width);

/** Whether the whole chart is inside the stage's box (to a pixel). */
const wholeInView = (page: Page) =>
  page.evaluate(() => {
    const s = document.querySelector(".fc-stage")!.getBoundingClientRect();
    const g = document.querySelector(".fc-stage svg")!.getBoundingClientRect();
    return g.left >= s.left - 1 && g.right <= s.right + 1 && g.top >= s.top - 1 && g.bottom <= s.bottom + 1;
  });

/** The bar's visible controls in order, each by its accessible name (the select by its label). */
async function barNames(page: Page): Promise<string[]> {
  return bar(page)
    .locator("button, select")
    .evaluateAll((els) =>
      els
        .filter((e) => (e as HTMLElement).offsetParent !== null)
        .map((e) => (e.tagName === "SELECT" ? (e as HTMLSelectElement).labels?.[0]?.textContent ?? "" : e.getAttribute("aria-label") ?? e.textContent ?? "").trim()),
    );
}

async function boxes(loc: Locator) {
  return loc.evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
}

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const vp of [
  { width: 1440, height: 900 },
  { width: 1100, height: 800 },
  { width: 900, height: 760 },
  { width: 390, height: 844 },
]) {
  test.describe(`${vp.width} x ${vp.height}`, () => {
    test.use({ viewport: vp });

    test("one bar: Function, Zoom out, Zoom in, Fit, Steps as text, Export, Full screen, in one row", async ({ page }) => {
      await chartFor(page, [{ name: "main.c", text: EVENS }], "main.c");
      expect(await barNames(page)).toEqual(["Function", "Zoom out", "Zoom in", "Fit", "Steps as text", "Export", "Full screen"]);
      // One row: every control's middle on the same line, and no label wrapping onto a second line.
      const controls = await boxes(bar(page).locator("button, select"));
      const mids = controls.map((r) => r.top + r.height / 2);
      expect(Math.max(...mids) - Math.min(...mids), "controls on one line").toBeLessThanOrEqual(2);
      const tallest = Math.max(...controls.map((r) => r.height));
      expect(tallest, "no wrapped label").toBeLessThanOrEqual(isNarrow(page) ? 44.5 : 40);
      // Targets: 24 px everywhere, 44 on phones.
      const least = isNarrow(page) ? 44 : 24;
      for (const r of controls) expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(least - 0.5);
      // The bar is the only tool row on this tab: Input, Restart Python and Clear are the Output tab's.
      // From 1100 px the chart has a board of its own and the console keeps its Output tab's row.
      await expect(bar(page)).toBeVisible();
      if (chartOnBoard(page)) await expect(page.locator("#panel .panel-actions")).toBeVisible();
      else await expect(page.locator("#panel .panel-actions")).toBeHidden();
      // Nothing of the bar is cut off, and the page never scrolls sideways.
      const b = (await bar(page).boundingBox())!;
      for (const r of controls) expect(r.right, "inside the bar").toBeLessThanOrEqual(b.x + b.width + 0.5);
      expect(await sideways(page)).toBe(0);
    });

    test("fit on open: the whole chart in view, no larger than full size; Fit brings it back after a zoom", async ({ page }) => {
      await chartFor(page, [{ name: "main.c", text: EVENS }], "main.c");
      const fitted = await scale(page);
      expect(fitted).toBeLessThanOrEqual(1.001);
      // Under the code (900 to 1099 px) the card is too short for this chart at a readable size:
      // there the chart stops at three quarters of full size and scrolls down (the "fit" tests below).
      // A phone fits it whole: its legend is folded behind the Key button (owner, 2026-11-19).
      const whole = vp.width !== 900;
      if (whole) expect(await wholeInView(page), "the whole chart in view").toBe(true);
      else expect(Math.abs(fitted - 0.75), "the readable floor").toBeLessThan(0.002);
      await page.locator("#fc-zoom-in").click();
      expect(await scale(page)).toBeGreaterThan(fitted);
      await page.locator("#fc-fit").click();
      expect(Math.abs((await scale(page)) - fitted)).toBeLessThan(0.002);
      if (whole) expect(await wholeInView(page)).toBe(true);
    });
  });
}

test.describe("fit", () => {
  test.use({ viewport: { width: 1100, height: 800 } });

  test("a chart taller than the card is fitted whole on open (the full-size drawing would overflow)", async ({ page }) => {
    await chartFor(page, [{ name: "main.c", text: EVENS }], "main.c");
    // The premise: at full size this chart is taller than the card here.
    const [h, room] = await page.evaluate(() => [(document.querySelector(".fc-stage svg") as SVGSVGElement).viewBox.baseVal.height, document.querySelector(".fc-stage")!.clientHeight]);
    expect(h, "premise: taller than the card").toBeGreaterThan(room);
    expect(await wholeInView(page)).toBe(true);
    expect(await scale(page)).toBeLessThan(1);
  });

  test("a very tall chart fits the width at a readable size and scrolls down, never sideways", async ({ page }) => {
    await chartFor(page, [{ name: "main.c", text: TALL }], "main.c");
    const s = await scale(page);
    expect(s, "readable: not below three quarters").toBeGreaterThanOrEqual(0.75 - 0.002);
    const fits = await page.evaluate(() => {
      const st = document.querySelector(".fc-stage")!;
      return { across: st.scrollWidth <= st.clientWidth, down: st.scrollHeight > st.clientHeight };
    });
    expect(fits).toEqual({ across: true, down: true });
  });

  test("a resize keeps a fitted chart fitted; after a zoom it keeps the zoom", async ({ page }) => {
    await chartFor(page, [{ name: "main.c", text: EVENS }], "main.c");
    const before = await scale(page);
    await page.setViewportSize({ width: 1100, height: 900 });
    await expect.poll(() => scale(page)).toBeGreaterThan(before + 0.01);
    expect(await wholeInView(page)).toBe(true);
    await page.locator("#fc-zoom-in").click();
    const zoomed = await scale(page);
    await page.setViewportSize({ width: 1100, height: 760 });
    await page.waitForTimeout(200);
    expect(Math.abs((await scale(page)) - zoomed)).toBeLessThan(0.002);
  });
});

test.describe("legend and colours", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const scheme of ["light", "dark"] as const) {
    test(`${scheme}: a legend under the chart names its shapes, each swatch in its shape's colours`, async ({ page }) => {
      await chartFor(page, [{ name: "main.c", text: EVENS }], "main.c", scheme);
      await expect(legend(page)).toBeVisible();
      await expect(legend(page).getByRole("listitem")).toHaveText(["Start and end", "Step", "Input or output", "Decision"]);
      const [l, s] = [(await legend(page).boundingBox())!, (await stage(page).boundingBox())!];
      expect(l.y, "under the chart").toBeGreaterThanOrEqual(s.y + s.height - 1);
      // Workbench (2026-11-18, the mock's neutral nodes): every kind is the same quiet box, told
      // apart by its shape alone, and the legend's swatch has the very outline and fill of its
      // shape in the chart. Exports keep the kinds' hues (render.test.ts KIND_LOOK).
      const looks = await page.evaluate(() => {
        const look = (el: Element | null) => (el ? { stroke: getComputedStyle(el).stroke, fill: getComputedStyle(el).fill } : null);
        // Not the box's focus ring (an unpainted rect drawn first).
        const shapeOf = (kind: string) => look(document.querySelector(`.fc-stage g[data-kind="${kind}"] :is(rect, polygon, circle):not(.fc-ring)`));
        const swatchOf = (kind: string) => look(document.querySelector(`.fc-legend [data-kind="${kind}"] :is(rect, polygon, circle)`));
        return Object.fromEntries(["start", "process", "io", "decision"].map((k) => [k, { shape: shapeOf(k), swatch: swatchOf(k) }]));
      });
      for (const [kind, { shape, swatch }] of Object.entries(looks)) {
        expect(shape, kind).not.toBeNull();
        expect(swatch, kind).toEqual(shape);
      }
      for (const kind of ["start", "io", "decision"]) expect(looks[kind].shape!.stroke, kind).toBe(looks.process.shape!.stroke);
      const strong = await page.evaluate(() => {
        const probe = document.body.appendChild(document.createElement("i"));
        probe.style.color = "var(--border-strong)";
        const c = getComputedStyle(probe).color;
        probe.remove();
        return c;
      });
      expect(looks.process.shape!.stroke, "the neutral outline").toBe(strong);
      // Swatches are pictures of the words beside them: hidden from screen readers.
      expect(await legend(page).locator("svg:not([aria-hidden=true])").count()).toBe(0);
    });
  }

  test("the legend lists only the shapes this chart uses, and follows the chart into full screen", async ({ page }) => {
    await chartFor(page, [{ name: "calls.c", text: CALLS }], "calls.c");
    await page.locator("#fc-picker").selectOption({ label: "main" });
    await expect(view(page)).toHaveAttribute("data-state", "ready");
    await expect(legend(page).getByRole("listitem")).toHaveText(["Start and end", "Step", "Decision", "Function call"]);
    await page.locator("#fc-full").click();
    const dialog = page.locator("dialog#fc-dialog");
    await expect(dialog.getByRole("list", { name: "Shapes" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("the dashed ring round the box at the cursor has a legend entry, shown only while a box holds the cursor", async ({ page }) => {
    await chartFor(page, [{ name: "main.c", text: EVENS }], "main.c");
    const entry = legend(page).locator("[data-caret]");
    // Line 1 (#include) is in no box: no ring, so the legend doesn't mention one.
    await page.locator(".cm-content .cm-line").first().click();
    await expect(page.locator('.fc-stage g[data-current="true"]')).toHaveCount(0);
    await expect(entry).toBeHidden();
    // A line inside main: its box gets the ring, and the legend names it, in the ring's own look.
    await page.locator(".cm-content .cm-line", { hasText: "scanf" }).click();
    await expect(page.locator('.fc-stage g[data-current="true"]')).toHaveCount(1);
    await expect(entry).toBeVisible();
    await expect(entry).toHaveText("Box at your cursor");
    const [ring, swatch] = await page.evaluate(() => {
      const look = (el: Element) => ({ stroke: getComputedStyle(el).stroke, dash: getComputedStyle(el).strokeDasharray });
      return [look(document.querySelector('.fc-stage g[data-current="true"] .fc-ring')!), look(document.querySelector(".fc-legend [data-caret] rect")!)];
    });
    expect(swatch).toEqual(ring);
    expect(await entry.locator("svg").getAttribute("aria-hidden")).toBe("true");
  });

  test("no chart, no legend: an empty file shows its message alone", async ({ page }) => {
    await chartFor(page, [{ name: "main.c", text: EVENS }, { name: "empty.c", text: "" }], "main.c");
    await expect(legend(page)).toBeVisible();
    await openFromTree(page, "empty.c");
    await expect(view(page)).toHaveAttribute("data-state", "empty");
    await expect(legend(page)).toBeHidden();
  });
});

test.describe("the Output tab's tool row", () => {
  // Under 1100 px the chart is the console's third tab (1000) or a view of its own (390); from 1100 px
  // it has a board of its own (the next test).
  for (const vp of [
    { width: 1000, height: 800 },
    { width: 390, height: 844 },
  ]) {
    test(`${vp.width} px: Input, Restart Python and Clear hide on the Flowchart tab and come back on Output`, async ({ page }) => {
      await page.setViewportSize(vp);
      await chartFor(page, [{ name: "main.py", text: "n = int(input())\nprint(n * 2)\n" }], "main.py");
      for (const id of ["#input-toggle", "#restart-python", "#clear-output"]) await expect(page.locator(id), id).toBeHidden();
      // Phones: under the chart the dock is its strip alone; Code, then All output (option A).
      if (isNarrow(page)) {
        await page.locator("#view-code").click();
        await page.locator("#dock-toggle").click();
      } else await page.locator("#ptab-output").click();
      for (const id of ["#input-toggle", "#restart-python", "#clear-output"]) await expect(page.locator(id), id).toBeVisible();
      await expect(bar(page)).toBeHidden();
    });
  }

  test("1440 px (Flow Board): the chart's bar on its board and the console's Input, Restart Python and Clear both show", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await chartFor(page, [{ name: "main.py", text: "n = int(input())\nprint(n * 2)\n" }], "main.py");
    await expect(page.locator("#chart-board .fc-toolbar")).toBeVisible();
    for (const id of ["#input-toggle", "#restart-python", "#clear-output"]) await expect(page.locator(`#panel ${id}`), id).toBeVisible();
  });
});

test.describe("phones", () => {
  for (const vp of [
    { width: 390, height: 844 },
    { width: 320, height: 640 },
  ]) {
    test(`${vp.width} px: the bar, the fitted chart and the legend fit the screen`, async ({ page }) => {
      await page.setViewportSize(vp);
      await chartFor(page, [{ name: "main.c", text: EVENS }], "main.c");
      expect(await sideways(page)).toBe(0);
      const b = (await bar(page).boundingBox())!;
      // 390 px holds the bar in one row; 320 px can't hold seven 44 px controls, so the end's three
      // (Steps as text, Export, Full screen) wrap together to a second row. Never overlapping.
      expect(b.height, vp.width >= 390 ? "one row" : "two rows at most").toBeLessThanOrEqual(vp.width >= 390 ? 60 : 108);
      const controls = await boxes(bar(page).locator("button, select"));
      for (const [i, r] of controls.entries()) {
        expect(r.right, `control ${i} inside the screen`).toBeLessThanOrEqual(vp.width + 0.5);
        for (const q of controls.slice(i + 1)) {
          const apart = r.right <= q.left + 0.5 || q.right <= r.left + 0.5 || r.bottom <= q.top + 0.5 || q.bottom <= r.top + 0.5;
          expect(apart, `controls ${i} and another overlap`).toBe(true);
        }
      }
      const s = (await stage(page).boundingBox())!;
      const g = (await chartSvg(page).boundingBox())!;
      expect(g.x + g.width, "the chart fits across").toBeLessThanOrEqual(s.x + s.width + 1);
      // The legend is folded (owner, 2026-11-19): a 44 px Key button in the chart's top-left
      // corner opens it over the chart, so the legend costs the chart no room.
      const key = keyButton(page);
      await expect(key).toBeVisible();
      await expect(key).toHaveAttribute("aria-expanded", "false");
      await expect(legend(page)).toBeHidden();
      const k = (await key.boundingBox())!;
      expect(Math.min(k.width, k.height), "a 44 px target").toBeGreaterThanOrEqual(43.5);
      expect(k.y, "under the bar").toBeGreaterThanOrEqual(b.y + b.height - 0.5);
      await key.click();
      await expect(key).toHaveAttribute("aria-expanded", "true");
      await expect(legend(page)).toBeVisible();
      await expect(legend(page).getByRole("listitem")).toHaveText(["Start and end", "Step", "Input or output", "Decision"]);
      const l = (await legend(page).boundingBox())!;
      expect(l.x, "inside the screen").toBeGreaterThanOrEqual(-0.5);
      expect(l.x + l.width, "inside the screen").toBeLessThanOrEqual(vp.width + 0.5);
      expect(l.y, "under the Key button").toBeGreaterThanOrEqual(k.y + k.height - 0.5);
      expect(l.y + l.height, "inside the chart's room").toBeLessThanOrEqual(s.y + s.height + 0.5);
      // Escape folds it and gives the focus back to Key; a second press of Key folds it too.
      await page.keyboard.press("Escape");
      await expect(legend(page)).toBeHidden();
      await expect(key).toBeFocused();
      await expect(key).toHaveAttribute("aria-expanded", "false");
      await key.click();
      await expect(legend(page)).toBeVisible();
      await key.click();
      await expect(legend(page)).toBeHidden();
      expect(await sideways(page)).toBe(0);
    });
  }

  test("390 px: a Python file's chart (the wide Program picker) still fits whole, legend folded", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await chartFor(page, [{ name: "evens.py", text: "total = 0\nfor n in range(1, 7):\n    if n % 2 == 0:\n        total += n\nprint(total)\n" }], "evens.py");
    await expect(legend(page)).toBeHidden();
    expect(await wholeInView(page), "the whole chart in view").toBe(true);
  });
});

test.describe("wide screens keep the legend open", () => {
  for (const vp of [
    { width: 1440, height: 900 },
    { width: 900, height: 760 },
  ]) {
    test(`${vp.width} px: no Key button; the legend shows under the chart`, async ({ page }) => {
      await page.setViewportSize(vp);
      await chartFor(page, [{ name: "main.c", text: EVENS }], "main.c");
      await expect(keyButton(page)).toBeHidden();
      await expect(legend(page)).toBeVisible();
    });
  }
});
