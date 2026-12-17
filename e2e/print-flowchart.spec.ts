// Save as PDF with the "Flowchart" option (src/flowchart/print-charts.ts): each chosen C, C++ or
// Python file is followed by its flowcharts, one per function in the Flowchart view's order, drawn
// by the real worker and grammars and the export's SVG; any file the flowchart can't draw prints its
// code with one sentence saying why, and the PDF is never blocked. As print.spec.ts: window.print is
// a recorder, the layout is checked with print media emulated, and in Chromium page.pdf() prints it
// for real (e2e/pdf-text.ts reads the pages back). Production build; the fixture fails on any
// console error, page error or failed request. Waits use state attributes.
import AxeBuilder from "@axe-core/playwright";
import { writeFileSync } from "node:fs";
import type { Page, Route } from "@playwright/test";
import { expect, importFiles, openApp, openFromTree, reloadApp, showFiles, test, tolerating } from "./helpers";
import { pdfPages } from "./pdf-text";

test.use({ serviceWorkers: "block" });
test.setTimeout(120_000);

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const TWO_C = '#include <stdio.h>\nint square(int x) {\n    return x * x;\n}\nint main(void) {\n    printf("%d", square(3));\n    return 0;\n}\n';
const PROG_PY = "def twice(x):\n    return 2 * x\n\nn = int(input())\nprint(twice(n))\n";
/** 60 ifs one after another: far taller than a page. */
const LONG_C = `int main(void) {\n    int x = 0;\n${Array.from({ length: 60 }, (_, i) => `    if (x > ${i}) x--;\n`).join("")}    return 0;\n}\n`;
/** More than 400 steps: the engine's limit. */
const HUGE_C = `int main(void) {\n    int x = 0;\n${Array.from({ length: 410 }, (_, i) => `    if (x > ${i}) x--;\n`).join("")}    return 0;\n}\n`;
const FILES = [{ name: "two.c", text: TWO_C }, { name: "prog.py", text: PROG_PY }, { name: "notes.txt", text: "Lab 4 notes\n" }];

const dialog = (page: Page) => page.locator("dialog#pdf-dialog");
const app = (page: Page) => page.locator("#app");
const option = (page: Page) => dialog(page).getByRole("checkbox", { name: "Flowchart" });
const section = (page: Page, path: string) => page.locator(`#print-root .print-file[data-path="${path}"]`);

/** window.print records which files and charts were in the page when it was called, and opens nothing. */
async function recordPrints(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __prints: unknown[] };
    w.__prints = [];
    window.print = () => {
      w.__prints.push({
        files: [...document.querySelectorAll<HTMLElement>(".print-file")].map((s) => s.dataset.path),
        charts: [...document.querySelectorAll(".print-chart-name")].map((h) => h.textContent),
      });
    };
  });
}
const prints = (page: Page) => page.evaluate(() => (window as unknown as { __prints: { files: string[]; charts: string[] }[] }).__prints);
const afterPrint = (page: Page) => page.evaluate(() => void dispatchEvent(new Event("afterprint")));

async function openWith(page: Page, files: { name: string; text: string }[]) {
  await openApp(page);
  await importFiles(page, files);
  await openFromTree(page, files[0].name);
  const dismiss = page.locator(".notice [aria-label='Dismiss notice']");
  if (await dismiss.isVisible()) await dismiss.click();
}

async function openDialog(page: Page) {
  await showFiles(page);
  await page.locator("#file-actions").click();
  await page.getByRole("menuitem", { name: "Save as PDF..." }).click();
  await expect(dialog(page)).toHaveAttribute("data-state", "ready");
}

/** Chooses `paths` (and only them) and presses the primary action; waits until the layout is in the page. */
async function printFiles(page: Page, paths: string[]) {
  for (const box of await dialog(page).locator("input[data-path]").all()) await box.setChecked(paths.includes((await box.getAttribute("data-path"))!));
  await dialog(page).getByRole("button", { name: "Open print dialog" }).click();
  await expect(app(page)).toHaveAttribute("data-print", "printing", { timeout: 60_000 });
}

/** The chart headings of one printed file, in order. */
const headings = (page: Page, path: string) => section(page, path).locator(".print-chart-name");

test("1: the Flowchart option is off by default, a labelled checkbox reached by Tab after Line numbers, and remembered on this device", async ({ page }) => {
  await recordPrints(page);
  await openWith(page, FILES);
  await openDialog(page);
  await expect(option(page)).not.toBeChecked();
  await expect(option(page)).toHaveAccessibleDescription("After each C, C++ or Python file: one chart per function.");
  // The keyboard path of its siblings: Line numbers, then Flowchart, then Output of the last run.
  await dialog(page).getByRole("checkbox", { name: "Line numbers" }).focus();
  await page.keyboard.press("Tab");
  await expect(option(page)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(option(page)).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(dialog(page).getByRole("checkbox", { name: "Output of the last run" })).toBeFocused();
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem("codeeditor:print")))!)).toEqual({ colours: "print", numbers: true, footer: true, flowchart: true, lastRun: false });
  const axe = await new AxeBuilder({ page }).include("#pdf-dialog").withTags(AXE_TAGS).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await openDialog(page);
  await expect(option(page)).toBeChecked();
});

test("2: off, the PDF is as before; on, each C and Python file is followed by its charts in the view's order, print-safe and fitted to the page, and a text file says why it has none", async ({ page }) => {
  await recordPrints(page);
  await openWith(page, FILES);
  await openDialog(page);
  await printFiles(page, ["two.c", "prog.py", "notes.txt"]);
  await expect(page.locator("#print-root .print-charts")).toHaveCount(0);
  await afterPrint(page);
  await expect(app(page)).toHaveAttribute("data-print", "done");

  await openDialog(page);
  await option(page).check();
  await printFiles(page, ["two.c", "prog.py", "notes.txt"]);
  // The list's order (the tree's), each file's charts in the view's order.
  expect((await prints(page)).at(-1)).toEqual({ files: ["notes.txt", "prog.py", "two.c"], charts: ["Flowchart of Program", "Flowchart of twice", "Flowchart of main", "Flowchart of square"] });
  await page.emulateMedia({ media: "print" });
  try {
    await expect(headings(page, "two.c")).toHaveText(["Flowchart of main", "Flowchart of square"]);
    await expect(headings(page, "prog.py")).toHaveText(["Flowchart of Program", "Flowchart of twice"]);
    // The code comes first, unchanged; the charts follow it.
    const two = section(page, "two.c");
    expect(await two.evaluate((s) => [...s.children].map((c) => c.className))).toEqual(["print-path", "print-table", "print-charts"]);
    await expect(two.locator(".print-c").nth(1)).toHaveText("int square(int x) {");
    // Each chart: the export's SVG (an image named for its function and file, its steps as its
    // description), nothing foreign in it, on white with the print-safe ink, never wider than the page.
    const svg = two.locator(".print-chart svg[role=img]").first();
    await expect(svg).toBeVisible();
    await expect(svg).toHaveAttribute("aria-label", "Flowchart of main in two.c");
    expect(await svg.locator("desc").textContent()).toMatch(/^1\. Start\. Next: step 2\./);
    expect(await svg.evaluate((s) => s.querySelector(":scope > rect")!.getAttribute("fill"))).toBe("#ffffff");
    await expect(page.locator("#print-root .print-charts :is(script, foreignObject, img, iframe)")).toHaveCount(0);
    for (const s of await page.locator("#print-root .print-chart svg").all()) {
      const [w, room] = await s.evaluate((el) => [el.getBoundingClientRect().width, el.closest(".print-file")!.getBoundingClientRect().width]);
      expect(w).toBeLessThanOrEqual(room + 0.5);
    }
    // Kept whole on a page, heading with it.
    expect(await two.locator(".print-chart").first().evaluate((el) => getComputedStyle(el).breakInside)).toBe("avoid");
    expect(await headings(page, "two.c").first().evaluate((el) => getComputedStyle(el).breakAfter)).toBe("avoid");
    // A text file: its code, and one plain sentence.
    await expect(section(page, "notes.txt").locator(".print-c")).toHaveText(["Lab 4 notes"]);
    await expect(section(page, "notes.txt").locator(".print-charts")).toHaveText("No flowchart: flowcharts are drawn for C, C++ and Python files.");
    await page.screenshot({ path: test.info().outputPath("print-media.png"), fullPage: true });
  } finally {
    await page.emulateMedia({ media: null });
  }
  await afterPrint(page);
  await expect(app(page)).toHaveAttribute("data-print", "done");
  await expect(page.locator("#print-root")).toHaveCount(0);
});

test("3 (Chromium): page.pdf prints them: a chart that fits a page is never cut across two, and a taller one goes on in bands headed continued, every box on paper once", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "page.pdf() is Chromium's");
  await recordPrints(page);
  // zlong.c lists after two.c in the tree, so two.c's charts come first in the PDF.
  await openWith(page, [{ name: "two.c", text: TWO_C }, { name: "zlong.c", text: LONG_C }]);
  await openDialog(page);
  await option(page).check();
  await printFiles(page, ["two.c", "zlong.c"]);
  await expect(section(page, "zlong.c").locator(".print-chart[data-fit=band]").first()).toBeAttached();
  // Counted now: page.pdf fires afterprint, which takes the layout away.
  const bands = await section(page, "zlong.c").locator(".print-chart[data-fit=band]").count();
  const pdf = await page.pdf({ preferCSSPageSize: true, format: "A4" });
  writeFileSync(test.info().outputPath("charts.pdf"), pdf);
  const pages = pdfPages(pdf).map((t) => t.replace(/\s+/g, ""));
  const where = (s: string) => pages.flatMap((p, i) => (p.includes(s) ? [i] : []));
  /** The text after a heading on its own page (the code above it repeats the same words). */
  const under = (heading: string) => {
    const i = where(heading)[0];
    expect(i, `${heading} is printed`).toBeDefined();
    return pages[i].slice(pages[i].indexOf(heading) + heading.length);
  };
  // two.c's charts: each heading and its boxes on one page (the drawing's text follows its heading there).
  expect(under("Flowchartofsquare")).toContain("returnx*x");
  const main = under("Flowchartofmain");
  for (const label of ['printf("%d",square(3))', "return0"]) expect(main, label).toContain(label);
  // zlong.c: the bands, each on its own page under "continued", and every decision drawn exactly once.
  expect(bands).toBeGreaterThan(1);
  expect(pages.filter((p) => p.includes("Flowchartofmain,continued")).length).toBe(bands - 1);
  const all = pages.join("|");
  for (let i = 0; i < 60; i++) expect(all.split(`x>${i}?`).length - 1, `x > ${i} ?`).toBe(1);
  await expect(app(page)).toHaveAttribute("data-print", "done");
});

test.describe("the C grammar can't be downloaded", () => {
  test.use(tolerating(/^HTTP 404: http:\/\/127\.0\.0\.1:\d+\/flowchart\//, /^Failed to load resource: the server responded with a status of 404/));

  test("4: the C file prints its code with one sentence; Python's charts are still drawn; nothing blocks the PDF", async ({ page }) => {
    await page.route("**/flowchart/*/tree-sitter-c.wasm", (route) => route.fulfill({ status: 404, body: "missing" }));
    await recordPrints(page);
    await openWith(page, [{ name: "prog.py", text: PROG_PY }, { name: "two.c", text: TWO_C }]);
    await openDialog(page);
    await option(page).check();
    await printFiles(page, ["prog.py", "two.c"]);
    await page.emulateMedia({ media: "print" });
    await expect(section(page, "two.c").locator(".print-c").first()).toHaveText("#include <stdio.h>");
    await expect(section(page, "two.c").locator(".print-charts")).toHaveText("No flowchart: the C flowchart tools couldn't be downloaded. Connect to the internet, then save the PDF again.");
    await expect(headings(page, "prog.py")).toHaveText(["Flowchart of Program", "Flowchart of twice"]);
    await page.emulateMedia({ media: null });
    await afterPrint(page);
    await expect(app(page)).toHaveAttribute("data-print", "done");
  });
});

test("5: an empty file and a function past 400 steps print with their sentence", async ({ page }) => {
  await recordPrints(page);
  await openWith(page, [{ name: "huge.c", text: HUGE_C }, { name: "empty.py", text: "\n" }]);
  await openDialog(page);
  await option(page).check();
  await printFiles(page, ["huge.c", "empty.py"]);
  await page.emulateMedia({ media: "print" });
  await expect(headings(page, "huge.c")).toHaveText(["Flowchart of main"]);
  await expect(section(page, "huge.c").locator(".print-chart-missing")).toHaveText("No flowchart: this function has more than 400 steps.");
  await expect(section(page, "empty.py").locator(".print-charts")).toHaveText("No flowchart: this file is empty.");
  await page.emulateMedia({ media: null });
  await afterPrint(page);
});

test.describe("while the flowchart tools download", () => {
  // The print's worker is stopped mid-download by the way out, which cancels its request for the grammar.
  test.use(tolerating(/^request failed: http:\/\/127\.0\.0\.1:\d+\/flowchart\/[^ ]+\.wasm (net::ERR_ABORTED|NS_BINDING_ABORTED|Load request cancelled)$/));

  /** Holds every request for the C grammar until released. */
  async function holdGrammar(page: Page) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const held: Route[] = [];
    await page.route("**/flowchart/*/tree-sitter-c.wasm", async (route) => {
      held.push(route);
      await gate;
      await route.continue().catch(() => {});
    });
    return { release, held };
  }

  test("6: the dialog shows it is drawing, and Print without flowcharts prints the code at once with a sentence", async ({ page }) => {
    const grammar = await holdGrammar(page);
    await recordPrints(page);
    await openWith(page, [{ name: "two.c", text: TWO_C }]);
    await openDialog(page);
    await option(page).check();
    await dialog(page).getByRole("button", { name: "Open print dialog" }).click();
    await expect(dialog(page)).toHaveAttribute("data-state", "charting");
    await expect(dialog(page).locator("#pdf-status")).toHaveText("Drawing the flowcharts. The first time, the flowchart tools download first.");
    const skip = dialog(page).getByRole("button", { name: "Print without flowcharts" });
    await expect(skip).toBeVisible();
    await expect.poll(() => grammar.held.length).toBeGreaterThan(0);
    const axe = await new AxeBuilder({ page }).include("#pdf-dialog").withTags(AXE_TAGS).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
    await skip.click();
    await expect(app(page)).toHaveAttribute("data-print", "printing");
    expect((await prints(page)).at(-1)).toEqual({ files: ["two.c"], charts: [] });
    await page.emulateMedia({ media: "print" });
    await expect(section(page, "two.c").locator(".print-charts")).toHaveText("No flowchart: the PDF was made without waiting for it.");
    await expect(section(page, "two.c").locator(".print-c").first()).toHaveText("#include <stdio.h>");
    await page.emulateMedia({ media: null });
    await afterPrint(page);
    await expect(app(page)).toHaveAttribute("data-print", "done");
    grammar.release();
  });

  test("7: Cancel while it is drawing closes the dialog and prints nothing", async ({ page }) => {
    const grammar = await holdGrammar(page);
    await recordPrints(page);
    await openWith(page, [{ name: "two.c", text: TWO_C }]);
    await openDialog(page);
    await option(page).check();
    await dialog(page).getByRole("button", { name: "Open print dialog" }).click();
    await expect(dialog(page)).toHaveAttribute("data-state", "charting");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);
    grammar.release();
    await page.waitForTimeout(500);
    expect(await prints(page)).toEqual([]);
    await expect(page.locator("#print-root")).toHaveCount(0);
  });
});

test("8: names stay text: a C++ operator< and a string of markup in the code are characters on paper, never elements", async ({ page }) => {
  await recordPrints(page);
  let alerted = false;
  page.on("dialog", (d) => ((alerted = true), void d.dismiss()));
  const cpp = [
    "#include <cstdio>",
    "struct P { int x; };",
    "bool operator<(const P& a, const P& b) {",
    "    return a.x < b.x;",
    "}",
    "int main() {",
    '    printf("<img src=x onerror=alert(1)>");',
    "    return 0;",
    "}",
    "",
  ].join("\n");
  await openWith(page, [{ name: "ops.cpp", text: cpp }]);
  await openDialog(page);
  await option(page).check();
  await printFiles(page, ["ops.cpp"]);
  await expect(headings(page, "ops.cpp")).toHaveText(["Flowchart of main", "Flowchart of operator<"]);
  await expect(page.locator("#print-root .print-charts :is(img, script, foreignObject)")).toHaveCount(0);
  expect(await page.locator("#print-root .print-charts").evaluate((el) => el.textContent!.includes("<img src=x onerror=alert(1)>"))).toBe(true);
  await afterPrint(page);
  expect(alerted).toBe(false);
});

test("9: with the editor's colours, the chart's ground is the editor's", async ({ page }) => {
  await recordPrints(page);
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("codeeditor:theme", "signal-dark"));
  await openWith(page, [{ name: "two.c", text: TWO_C }]);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await openDialog(page);
  await dialog(page).getByRole("radio", { name: "The editor's colours" }).check();
  await option(page).check();
  await printFiles(page, ["two.c"]);
  const bg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim().toLowerCase());
  expect(await section(page, "two.c").locator(".print-chart svg").first().evaluate((s) => s.querySelector(":scope > rect")!.getAttribute("fill"))).toBe(bg);
  await afterPrint(page);
});

test.describe("offline, once the tools were kept", () => {
  test.use({ serviceWorkers: "allow" });
  test.setTimeout(300_000);

  test("10: after a chart was drawn once online, printing with flowcharts works offline", async ({ page, context }) => {
    await recordPrints(page);
    await openWith(page, [{ name: "two.c", text: TWO_C }]);
    // The service worker registers after a quiet minute when Python hasn't started (main.ts).
    await expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state ?? "none"), { timeout: 150_000 })
      .toBe("activated");
    await reloadApp(page);
    expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), "page controlled by the service worker").toBe(true);
    // Drawn once online, under the service worker: the tools are kept.
    await openDialog(page);
    await option(page).check();
    await printFiles(page, ["two.c"]);
    await expect(headings(page, "two.c")).toHaveText(["Flowchart of main", "Flowchart of square"]);
    await afterPrint(page);
    await expect.poll(() => page.evaluate(async () => (await caches.has("codeeditor-flowchart")) && (await (await caches.open("codeeditor-flowchart")).keys()).length)).toBeGreaterThanOrEqual(2);
    await page.waitForLoadState("networkidle");
    await context.setOffline(true);
    await reloadApp(page);
    await openDialog(page);
    await expect(option(page)).toBeChecked();
    await printFiles(page, ["two.c"]);
    await expect(headings(page, "two.c")).toHaveText(["Flowchart of main", "Flowchart of square"]);
    await expect(section(page, "two.c").locator(".print-chart svg[role=img]")).toHaveCount(2);
    await afterPrint(page);
    await context.setOffline(false);
  });
});
