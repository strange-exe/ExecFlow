// Save as PDF with "Output of the last run" (core/run-sheet.ts, ui/print-run.ts): a lab sheet asks
// for the code, its flowchart and a sample run on paper. Each chosen file that ran this session is
// followed by its last run: the arguments, the input given first and typed while it ran, the output
// as the Output panel showed it (stderr marked with a bar, typed input bold and underlined), and the
// result with its date and time. The run is kept in memory only. As print.spec.ts: window.print is a
// recorder, the layout is checked with print media emulated, and in Chromium page.pdf() prints it
// for real (e2e/pdf-text.ts reads the pages back). Production build; the fixture fails on any
// console error, page error or failed request. Waits use state attributes.
import AxeBuilder from "@axe-core/playwright";
import { writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, importFiles, openApp, openFromTree, openInputBox, reloadApp, run, setCode, showFiles, test } from "./helpers";
import { pdfPages } from "./pdf-text";

test.use({ serviceWorkers: "block" });
test.setTimeout(150_000);

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** Reads a number from the Input box, a name typed while it runs, and writes to both streams. */
const LAB = [
  "import sys",
  "n = int(input())",
  'name = input("Name: ")',
  'print("Hello,", name)',
  'print("n squared is", n * n)',
  'print("careful: n is small", file=sys.stderr)',
  "",
].join("\n");
const OTHER = 'print("never run")\n';
const FILES = [{ name: "lab.py", text: LAB }, { name: "other.py", text: OTHER }, { name: "notes.txt", text: "Lab 4 notes\n" }];

const dialog = (page: Page) => page.locator("dialog#pdf-dialog");
const app = (page: Page) => page.locator("#app");
const option = (page: Page) => dialog(page).getByRole("checkbox", { name: "Output of the last run" });
const section = (page: Page, path: string) => page.locator(`#print-root .print-file[data-path="${path}"]`);
const sheet = (page: Page, path: string) => section(page, path).locator(".print-run");
/** The printed output's rows, as text. */
const outputRows = (page: Page, path: string) => sheet(page, path).locator('.print-out[data-part="output"] .print-c');

async function recordPrints(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __prints: unknown[] };
    w.__prints = [];
    window.print = () => {
      w.__prints.push({ files: [...document.querySelectorAll<HTMLElement>(".print-file")].map((s) => s.dataset.path), runs: document.querySelectorAll(".print-run").length });
    };
  });
}
const prints = (page: Page) => page.evaluate(() => (window as unknown as { __prints: { files: string[]; runs: number }[] }).__prints);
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

async function printFiles(page: Page, paths: string[]) {
  for (const box of await dialog(page).locator("input[data-path]").all()) await box.setChecked(paths.includes((await box.getAttribute("data-path"))!));
  await dialog(page).getByRole("button", { name: "Open print dialog" }).click();
  await expect(app(page)).toHaveAttribute("data-print", "printing", { timeout: 60_000 });
}

/** Runs lab.py with "4" in the Input box and "Ada" typed when it asks; returns the console's text. */
async function runLab(page: Page) {
  await openInputBox(page);
  await page.locator("#stdin").fill("4\n");
  const { status, output } = await run(page, { input: ["Ada"], timeout: 90_000 });
  expect(status).toBe("ok");
  return output;
}

test("1: the option is off by default, a labelled checkbox reached by Tab after Flowchart, and remembered on this device", async ({ page }) => {
  await recordPrints(page);
  await openWith(page, FILES);
  await openDialog(page);
  await expect(option(page)).not.toBeChecked();
  await expect(option(page)).toHaveAccessibleDescription("After each file: the input, output and result of its last run since ExecFlow was opened.");
  await dialog(page).getByRole("checkbox", { name: "Flowchart" }).focus();
  await page.keyboard.press("Tab");
  await expect(option(page)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(option(page)).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(dialog(page).getByRole("checkbox", { name: '"Made with ExecFlow" footer' })).toBeFocused();
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem("codeeditor:print")))!)).toEqual({ colours: "print", numbers: true, footer: true, flowchart: false, lastRun: true });
  const axe = await new AxeBuilder({ page }).include("#pdf-dialog").withTags(AXE_TAGS).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  await dialog(page).screenshot({ path: test.info().outputPath("dialog.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await openDialog(page);
  await expect(option(page)).toBeChecked();
  // Off, the PDF is as it was: no run section at all.
  await option(page).uncheck();
  await printFiles(page, ["lab.py"]);
  expect((await prints(page)).at(-1)).toEqual({ files: ["lab.py"], runs: 0 });
  await afterPrint(page);
});

test("2: a file that ran prints its input, its output as the panel showed it with stderr and typed input marked, and its result with the date and time; others say why they have none", async ({ page }) => {
  await recordPrints(page);
  await openWith(page, FILES);
  const consoleText = await runLab(page);
  await openDialog(page);
  await option(page).check();
  await dialog(page).getByRole("checkbox", { name: "Flowchart" }).check();
  await printFiles(page, ["lab.py", "other.py", "notes.txt"]);
  expect((await prints(page)).at(-1)).toEqual({ files: ["lab.py", "notes.txt", "other.py"], runs: 3 });
  await page.emulateMedia({ media: "print" });
  try {
    const lab = section(page, "lab.py");
    // After the code and its flowcharts; headings in order: the path (h1), the section (h2), its parts (h3).
    expect(await lab.evaluate((s) => [...s.children].map((c) => c.className))).toEqual(["print-path", "print-table", "print-charts", "print-run"]);
    expect(await sheet(page, "lab.py").evaluate((s) => [...s.querySelectorAll("h1, h2, h3")].map((h) => `${h.tagName} ${h.textContent}`))).toEqual([
      "H2 Output of the last run", "H3 Input", "H3 Output",
    ]);
    await expect(sheet(page, "lab.py")).toHaveAttribute("data-run", "current");
    // The input: the Input box's text, then what was typed, in order.
    await expect(sheet(page, "lab.py").locator('.print-out[data-part="given"] .print-c')).toHaveText(["4"]);
    await expect(sheet(page, "lab.py").locator('.print-out[data-part="typed"] .print-c')).toHaveText(["Ada"]);
    // The output: line for line what the Output panel showed.
    const rows = await outputRows(page, "lab.py").allTextContents();
    expect(rows.join("\n")).toBe(consoleText.replace(/\n$/, ""));
    expect(rows).toEqual(["Name: Ada", "Hello, Ada", "n squared is 16", "careful: n is small"]);
    // stderr has a bar (a shape, not only a colour); stdout has none; what was typed is bold and underlined.
    const bar = (i: number) => outputRows(page, "lab.py").nth(i).evaluate((td) => [td.closest("tr")!.hasAttribute("data-err"), getComputedStyle(td).borderLeftStyle, getComputedStyle(td).borderLeftColor]);
    const [errRow, errStyle, errColour] = await bar(3);
    const [outRow, , outColour] = await bar(1);
    expect([errRow, errStyle, outRow]).toEqual([true, "solid", false]);
    expect(outColour).toBe("rgba(0, 0, 0, 0)");
    expect(errColour).not.toBe(outColour);
    const typed = outputRows(page, "lab.py").first().locator(".o-echo");
    await expect(typed).toHaveText("Ada");
    expect(await typed.evaluate((e) => [getComputedStyle(e).fontWeight, getComputedStyle(e).textDecorationLine])).toEqual(["600", "underline"]);
    await expect(sheet(page, "lab.py").locator(".print-run-note")).toContainText(["Lines with a bar at the left hold error output (stderr). Typed input is bold and underlined."]);
    // Monospace like the code, and wrapped like its long lines.
    expect(await outputRows(page, "lab.py").first().evaluate((td) => [getComputedStyle(td).whiteSpace, getComputedStyle(td).fontFamily === getComputedStyle(document.querySelector(".print-table:not(.print-out) .print-c")!).fontFamily])).toEqual(["pre-wrap", true]);
    // The result, with its date and time.
    await expect(sheet(page, "lab.py").locator(".print-run-result")).toHaveText(/^Result: Finished, exit code 0, ran in \d+(\.\d)? (ms|s), Python used \d+ MB of 512 MB\. Run on.*\d{4}.*\d{1,2}:\d{2}.*\.$/);
    // Rows and headings are never cut from what follows across a page.
    expect(await outputRows(page, "lab.py").first().evaluate((td) => getComputedStyle(td.closest("tr")!).breakInside)).toBe("avoid");
    expect(await sheet(page, "lab.py").locator("h2").evaluate((el) => getComputedStyle(el).breakAfter)).toBe("avoid");
    // A file that didn't run, and one that can't: one plain sentence each.
    await expect(sheet(page, "other.py")).toHaveText("No output: this file hasn't been run since ExecFlow was opened.");
    await expect(sheet(page, "notes.txt")).toHaveText("No output: only .py, .c and .cpp files run.");
    await page.screenshot({ path: test.info().outputPath("print-media.png"), fullPage: true });
  } finally {
    await page.emulateMedia({ media: null });
  }
  await afterPrint(page);
  await expect(page.locator("#print-root")).toHaveCount(0);
});

test("3: after an edit the sheet says the output is from an earlier version; a reload forgets the run (memory only)", async ({ page }) => {
  await recordPrints(page);
  await openWith(page, FILES);
  await runLab(page);
  await setCode(page, LAB.replace("n * n", "n * n * n"));
  await openDialog(page);
  await option(page).check();
  await printFiles(page, ["lab.py"]);
  await expect(sheet(page, "lab.py")).toHaveAttribute("data-run", "stale");
  await expect(sheet(page, "lab.py").locator(".print-run-note").first()).toHaveText("The code has changed since this run, so this output is from an earlier version of the file.");
  await expect(outputRows(page, "lab.py").nth(2)).toHaveText("n squared is 16");
  await afterPrint(page);
  // Nothing of the run is kept on this device: after a reload the file has no run.
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => localStorage.getItem(k)!.includes("n squared")))).toEqual([]);
  await reloadApp(page);
  await openDialog(page);
  await expect(option(page)).toBeChecked();
  await printFiles(page, ["lab.py"]);
  await expect(sheet(page, "lab.py")).toHaveText("No output: this file hasn't been run since ExecFlow was opened.");
  await afterPrint(page);
});

test("4: program output stays text: markup, a direction override and a control character print as characters and visible tags; a failed run's error line is marked", async ({ page }) => {
  await recordPrints(page);
  let alerted = false;
  page.on("dialog", (d) => ((alerted = true), void d.dismiss()));
  const evil = [
    'print("<img src=x onerror=alert(1)>")',
    'print("photo" + chr(0x202E) + "gnp.exe" + chr(7))',
    "print(1 / 0)",
    "",
  ].join("\n");
  await openWith(page, [{ name: "evil.py", text: evil }]);
  const { status } = await run(page, { timeout: 90_000 });
  expect(status).toBe("error");
  await openDialog(page);
  await option(page).check();
  await printFiles(page, ["evil.py"]);
  await expect(sheet(page, "evil.py").locator(":is(img, script, iframe, object, embed, svg)")).toHaveCount(0);
  await expect(outputRows(page, "evil.py").first()).toHaveText("<img src=x onerror=alert(1)>");
  await expect(outputRows(page, "evil.py").nth(1)).toHaveText("photo[U+202E]gnp.exe[U+0007]");
  const rlo = String.fromCodePoint(0x202e);
  expect(await sheet(page, "evil.py").evaluate((s, c) => s.textContent!.includes(c), rlo)).toBe(false);
  // The exception: on stderr (its bar), and the lifted line drawn strong as in the panel.
  const strong = sheet(page, "evil.py").locator(".o-strong");
  await expect(strong).toHaveText("ZeroDivisionError: division by zero");
  expect(await strong.evaluate((e) => [e.closest("tr")!.hasAttribute("data-err"), getComputedStyle(e).fontWeight])).toEqual([true, "600"]);
  await expect(sheet(page, "evil.py").locator(".print-run-result")).toHaveText(/^Result: (Error|Exited with code \d+), ran in .+\. Run on .+\.$/);
  await afterPrint(page);
  expect(alerted).toBe(false);
});

test("5: output past 500 lines keeps its last 500, with a sentence saying how many were left out", async ({ page }) => {
  await recordPrints(page);
  await openWith(page, [{ name: "many.py", text: "for i in range(1, 601):\n    print(i)\n" }]);
  expect((await run(page, { timeout: 90_000 })).status).toBe("ok");
  await openDialog(page);
  await option(page).check();
  await printFiles(page, ["many.py"]);
  await expect(outputRows(page, "many.py")).toHaveCount(500);
  await expect(outputRows(page, "many.py").first()).toHaveText("101");
  await expect(outputRows(page, "many.py").last()).toHaveText("600");
  await expect(sheet(page, "many.py").locator(".print-run-note")).toHaveText(["No input was given.", "Only the last 500 of the 600 lines of the output are printed: the first 100 are left out."]);
  await afterPrint(page);
});

test("6 (Chromium): page.pdf prints the run: every output line once, whole, after the code", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "page.pdf() is Chromium's");
  await recordPrints(page);
  // About two pages of output, some lines long enough to wrap.
  const code = 'for i in range(1, 121):\n    print(f"row {i:03d} " + ("wrap " * 30 if i % 10 == 0 else "end"))\n';
  await openWith(page, [{ name: "rows.py", text: code }]);
  expect((await run(page, { timeout: 90_000 })).status).toBe("ok");
  await openDialog(page);
  await option(page).check();
  await printFiles(page, ["rows.py"]);
  await expect(outputRows(page, "rows.py")).toHaveCount(120);
  const pdf = await page.pdf({ preferCSSPageSize: true, format: "A4" });
  writeFileSync(test.info().outputPath("run.pdf"), pdf);
  const pages = pdfPages(pdf).map((t) => t.replace(/\s+/g, ""));
  expect(pages.length).toBeGreaterThan(2);
  const all = pages.join("|");
  // Text comes back in drawing order, where the rows (position: relative) follow the page's other
  // text: compare pages, not places on a page.
  const pageOf = (s: string) => pages.findIndex((t) => t.includes(s));
  expect(pageOf("Outputofthelastrun")).toBeGreaterThanOrEqual(pageOf("foriinrange(1,121)"));
  expect(pageOf("row120")).toBeGreaterThan(pageOf("row001"));
  for (let i = 1; i <= 120; i++) {
    const row = `row${String(i).padStart(3, "0")}`;
    expect(all.split(row).length - 1, row).toBe(1);
    // A wrapped line stays on one page: its start and its end are on the same page.
    if (i % 10 === 0) {
      const p = pages.findIndex((t) => t.includes(row));
      expect(pages[p].slice(pages[p].indexOf(row)), row).toContain("wrap".repeat(30));
    }
  }
  expect(all.split("Result:Finished,exitcode0,ranin").length - 1).toBe(1);
  await expect(app(page)).toHaveAttribute("data-print", "done");
});
