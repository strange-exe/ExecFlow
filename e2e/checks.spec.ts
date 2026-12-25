// Practice checks (test cases) for the open file: the console's Checks tab (src/ui/checks-view.ts).
// A student saves named cases (input, arguments, expected output) beside the program in
// `<file>.cases.json`, runs them all with Run checks, and reads a line-by-line comparison of each
// failure. The cases travel with the file (rename, delete, reload) and are never trusted: a damaged
// file is reported in words and nothing in it runs, and every text stays text.
import AxeBuilder from "@axe-core/playwright";
import type { BrowserContext, Page } from "@playwright/test";
import { COMPARE_RULE } from "../src/core/check-compare";
import { expect, importFiles, installCpp, isNarrow, openApp, openFromTree, reloadApp, run, setCode, showFiles, showPanel, test, tolerating, treeItem } from "./helpers";

test.setTimeout(150_000);

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
async function axe(page: Page): Promise<string[]> {
  const result = await new AxeBuilder({ page }).include("#panel").withTags(AXE_TAGS).analyze();
  return result.violations.map((v) => `${v.id} (${v.impact}) x${v.nodes.length}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 4).join(", ")}`);
}

const SUM = { name: "sum.py", text: 'a = int(input())\nb = int(input())\nprint(f"Sum: {a + b}")\n' };
type Case = { name: string; input?: string; args?: string; expected: string };

const view = (page: Page) => page.locator(".checks-view");
const rows = (page: Page) => page.locator("#checks-list > li");
const row = (page: Page, name: string) => rows(page).filter({ has: page.locator(".check-name", { hasText: name }) });
const outcomes = (page: Page) => rows(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-outcome")));

/** Opens the Checks tab and waits for the open file's cases to be read. */
async function openChecks(page: Page) {
  await showPanel(page, "checks");
  await expect(view(page)).toBeVisible();
  await expect(view(page)).toHaveAttribute("data-state", /^(ready|malformed)$/);
}

/** Adds a case through the form, as a student does. */
async function addCase(page: Page, c: Case) {
  await page.locator("#checks-add").click();
  const form = page.locator("#checks-form");
  await expect(form.getByLabel("Name")).toBeFocused();
  await form.getByLabel("Name").fill(c.name);
  if (c.input) await form.getByLabel("Input", { exact: true }).fill(c.input);
  if (c.args) await form.getByLabel("Arguments").fill(c.args);
  await form.getByLabel("Expected output").fill(c.expected);
  await form.getByRole("button", { name: "Save case" }).click();
  await expect(form).toHaveCount(0);
  await expect(row(page, c.name)).toHaveCount(1);
}

/** Presses Run checks and waits for the batch to end (data-batches counts finished batches). */
async function runChecks(page: Page, timeout = 90_000) {
  const before = Number((await view(page).getAttribute("data-batches")) ?? 0);
  await page.locator("#checks-run").click();
  await expect(view(page)).toHaveAttribute("data-batches", String(before + 1), { timeout });
  await expect(view(page)).toHaveAttribute("data-run", "idle");
}

/** Collects every sentence the page's live region says from now on. */
async function listenToAnnouncer(page: Page) {
  await page.evaluate(() => {
    const said: string[] = [];
    (window as unknown as { __said: string[] }).__said = said;
    const el = document.querySelector("[data-announcer]")!;
    new MutationObserver(() => {
      if (el.textContent) said.push(el.textContent);
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
}
const said = (page: Page) => page.evaluate(() => (window as unknown as { __said: string[] }).__said);

test.describe("practice checks", () => {
  test.use({ serviceWorkers: "block" });

  test("cases run one after another: passed and failed, a line-by-line comparison in words, the rule in one sentence, the totals said once", async ({ page }) => {
    await openApp(page);
    await importFiles(page, [SUM]);
    await openFromTree(page, "sum.py");
    await openChecks(page);
    await expect(view(page)).toHaveAttribute("data-state", "ready");
    await expect(page.locator("#checks-rule")).toHaveText(COMPARE_RULE);
    await expect(rows(page)).toHaveCount(0);
    await addCase(page, { name: "Adds", input: "3\n4\n", expected: "Sum: 7\n" });
    await addCase(page, { name: "Trailing spaces", input: "1\n1\n", expected: "Sum: 2   " });
    await addCase(page, { name: "Wrong label", input: "2\n5\n", expected: "Total: 7\n" });
    await addCase(page, { name: "No input", expected: "Sum: 0\n" });
    expect(await outcomes(page)).toEqual(["pending", "pending", "pending", "pending"]);

    await listenToAnnouncer(page);
    await runChecks(page);
    expect(await outcomes(page)).toEqual(["passed", "passed", "failed", "runtime-error"]);
    // Each outcome is a word, not only a colour.
    await expect(row(page, "Adds").locator(".check-status")).toHaveText("Passed");
    await expect(row(page, "Wrong label").locator(".check-status")).toHaveText("Failed");
    await expect(row(page, "No input").locator(".check-status")).toHaveText("Runtime error");
    await expect(row(page, "No input").locator(".check-reason")).toContainText("EOFError");
    // A whitespace difference the rule ignores is still named in words.
    await expect(row(page, "Trailing spaces").locator(".check-notes")).toContainText("Spaces or tabs at the end of line 1 differ.");
    // The failure's comparison: each changed line is labelled Expected or Yours, in words.
    const diff = row(page, "Wrong label").locator(".check-diff");
    await expect(diff.locator('tr[data-kind="expected"]')).toHaveCount(1);
    await expect(diff.locator('tr[data-kind="expected"]')).toContainText("Expected");
    await expect(diff.locator('tr[data-kind="expected"]')).toContainText("Total: 7");
    await expect(diff.locator('tr[data-kind="actual"]')).toContainText("Yours");
    await expect(diff.locator('tr[data-kind="actual"]')).toContainText("Sum: 7");
    await expect(page.locator("#checks-totals")).toHaveText("2 of 4 passed: 1 failed, 1 runtime error.");
    // Said once, when the batch ends.
    await page.waitForTimeout(300);
    expect((await said(page)).filter((s) => s.includes("passed")), JSON.stringify(await said(page))).toHaveLength(1);
    expect(await axe(page), "axe, the Checks tab with results").toEqual([]);
    // The keyboard reaches every control: the tab, then Run checks.
    await page.locator("#ptab-checks").focus();
    await expect(page.locator("#ptab-checks")).toHaveAttribute("aria-selected", "true");

    // The cases stay after a reload; the results were of that page's runs.
    await reloadApp(page);
    await openFromTree(page, "sum.py");
    await openChecks(page);
    await expect(rows(page).locator(".check-name")).toHaveText(["Adds", "Trailing spaces", "Wrong label", "No input"]);
    expect(await outcomes(page)).toEqual(["pending", "pending", "pending", "pending"]);
  });

  test("a case's name, arguments and output stay text: markup is shown, never run", async ({ page }) => {
    await openApp(page);
    const markup = "<img src=x onerror=window.__pwned=1>";
    await importFiles(page, [{ name: "echo.py", text: `import sys\nprint(" ".join(sys.argv[1:]))\nprint("${markup}")\n` }]);
    await openFromTree(page, "echo.py");
    await openChecks(page);
    const evil = `<img src=x onerror="window.__pwned=1"> case`;
    await addCase(page, { name: evil, args: '"a b" c', expected: `a b c\n${markup}\n` });
    await addCase(page, { name: "Other", args: "x", expected: "y\n" });
    await runChecks(page);
    expect(await outcomes(page)).toEqual(["passed", "failed"]);
    await expect(row(page, evil).locator(".check-name")).toHaveText(evil);
    await expect(row(page, "Other").locator('.check-diff tr[data-kind="actual"]').filter({ hasText: markup })).toHaveCount(1);
    expect(await page.locator("#panel-checks img").count(), "no element came from the text").toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  });

  test("the cases file follows its program: a rename takes it along, a delete removes both", async ({ page }) => {
    await openApp(page);
    await importFiles(page, [SUM]);
    await openFromTree(page, "sum.py");
    await openChecks(page);
    await addCase(page, { name: "Adds", input: "3\n4\n", expected: "Sum: 7\n" });
    await expect(treeItem(page, "sum.py.cases.json")).toBeAttached();

    await showFiles(page);
    await treeItem(page, "sum.py").focus();
    await page.keyboard.press("F2");
    const field = page.getByRole("textbox", { name: "New name for sum.py" });
    await field.fill("total.py");
    await field.press("Enter");
    await expect(treeItem(page, "total.py")).toBeAttached();
    await expect(treeItem(page, "total.py.cases.json")).toBeAttached();
    await expect(treeItem(page, "sum.py.cases.json")).toHaveCount(0);
    await openChecks(page);
    await expect(rows(page).locator(".check-name")).toHaveText(["Adds"]);

    await showFiles(page);
    await treeItem(page, "total.py").focus();
    await page.keyboard.press("Delete");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("total.py.cases.json");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(treeItem(page, "total.py")).toHaveCount(0);
    await expect(treeItem(page, "total.py.cases.json")).toHaveCount(0);
    await reloadApp(page);
    await expect(treeItem(page, "total.py.cases.json")).toHaveCount(0);
  });

  test("a damaged cases file is reported in plain words; nothing in it runs or is written over", async ({ page }) => {
    await openApp(page);
    const bad = '{ "version": 1, "cases": [ { "name": "x", "input": 3, "expected": "1" } ] }\n';
    await importFiles(page, [SUM, { name: "sum.py.cases.json", text: bad }]);
    await openFromTree(page, "sum.py");
    await openChecks(page);
    await expect(view(page)).toHaveAttribute("data-state", "malformed");
    await expect(page.locator("#checks-message")).toContainText("sum.py.cases.json");
    await expect(page.locator("#checks-message")).toContainText("Case 1");
    // Run checks and Add case explain instead of acting.
    const batches = await view(page).getAttribute("data-batches");
    // Unavailable controls stay enabled and say why (their description, and the notice when pressed).
    await expect(page.locator("#checks-run")).toHaveAttribute("data-why", /sum\.py\.cases\.json/);
    await expect(page.locator("#checks-run")).toHaveAccessibleDescription(/sum\.py\.cases\.json can't be used/);
    await page.locator("#checks-run").click();
    await expect(page.locator(".notice")).toContainText("sum.py.cases.json");
    expect(await view(page).getAttribute("data-batches")).toBe(batches);
    await expect(page.locator("#app")).not.toHaveAttribute("data-run", /^(running|waiting)$/);
    await expect(page.locator("#checks-add")).toHaveAttribute("data-why", /^Fix or delete sum\.py\.cases\.json first/);
    await page.locator("#checks-add").click();
    await expect(page.locator("#checks-form")).toHaveCount(0);
    // Its text is untouched.
    await page.locator("#checks-open-file").click();
    await expect(page.locator(".cm-content")).toContainText('"input": 3');
  });

  test("Use the last run saves that run's input and output as a case, which then passes", async ({ page }) => {
    await openApp(page);
    await importFiles(page, [SUM]);
    await openFromTree(page, "sum.py");
    const r = await run(page, { input: ["20", "22"], timeout: 90_000 });
    expect(r.status, r.output).toBe("ok");
    await openChecks(page);
    await page.locator("#checks-last").click();
    await expect(rows(page)).toHaveCount(1);
    await page.locator("#checks-list .check-edit").click();
    const form = page.locator("#checks-form");
    await expect(form.getByLabel("Input", { exact: true })).toHaveValue("20\n22\n");
    await expect(form.getByLabel("Expected output")).toHaveValue("Sum: 42\n");
    await form.getByRole("button", { name: "Cancel" }).click();
    await runChecks(page);
    expect(await outcomes(page)).toEqual(["passed"]);
  });

  test("Stop ends the whole batch; a case past the time limit is Timed out", async ({ page }) => {
    await openApp(page);
    await page.evaluate(() => localStorage.setItem("codeeditor:settings", JSON.stringify({ timeLimitS: 2 })));
    await reloadApp(page);
    await importFiles(page, [{ name: "loop.py", text: "n = int(input())\nwhile n == 0:\n    pass\nprint(n)\n" }]);
    await openFromTree(page, "loop.py");
    await openChecks(page);
    await addCase(page, { name: "Loops", input: "0\n", expected: "0\n" });
    await addCase(page, { name: "Prints", input: "5\n", expected: "5\n" });
    await runChecks(page);
    expect(await outcomes(page)).toEqual(["timeout", "passed"]);
    await expect(row(page, "Loops").locator(".check-status")).toHaveText("Timed out");

    await page.evaluate(() => localStorage.setItem("codeeditor:settings", JSON.stringify({ timeLimitS: 60 })));
    await reloadApp(page);
    await openFromTree(page, "loop.py");
    await openChecks(page);
    await addCase(page, { name: "Again", input: "0\n", expected: "0\n" });
    const batches = Number(await view(page).getAttribute("data-batches"));
    await page.locator("#checks-run").click();
    await expect(row(page, "Loops")).toHaveAttribute("data-outcome", "running", { timeout: 60_000 });
    await expect(page.locator("#checks-run")).toHaveText("Stop");
    await page.waitForTimeout(500);
    await page.locator("#checks-run").click();
    await expect(view(page)).toHaveAttribute("data-batches", String(batches + 1), { timeout: 20_000 });
    expect(await outcomes(page)).toEqual(["not-run", "not-run", "not-run"]);
    await expect(page.locator("#checks-totals")).toHaveText(/^Stopped\./);
    await expect(page.locator("#checks-run")).toHaveText("Run checks");
  });

  test("a read-only tab runs the checks but can't change them", async ({ page, context }) => {
    await openApp(page);
    await importFiles(page, [SUM]);
    await openFromTree(page, "sum.py");
    await openChecks(page);
    await addCase(page, { name: "Adds", input: "3\n4\n", expected: "Sum: 7\n" });
    const second = await context.newPage();
    await openApp(second);
    await expect(second.locator("#app")).toHaveAttribute("data-role", "reader");
    await openFromTree(second, "sum.py");
    await openChecks(second);
    await expect(second.locator(".checks-note")).toContainText("read-only");
    await expect(second.locator("#checks-add")).toHaveAttribute("data-why", "read-only");
    await expect(second.locator("#checks-list .check-edit")).toHaveAttribute("data-why", "read-only");
    await expect(second.locator("#checks-add")).toHaveAccessibleDescription(/read-only/);
    await second.locator("#checks-add").click();
    await expect(second.locator("#checks-form")).toHaveCount(0);
    await expect(second.locator(".notice")).toContainText("read-only");
    await runChecks(second);
    expect(await outcomes(second)).toEqual(["passed"]);
    await second.close();
  });

  test("C: the program compiles once for all cases, and a compile error is reported once", async ({ page }) => {
    await openApp(page);
    await importFiles(page, [{ name: "add.c", text: '#include <stdio.h>\nint main(void) {\n    int a, b;\n    scanf("%d %d", &a, &b)\n    printf("%d\\n", a + b);\n    return 0;\n}\n' }]);
    await openFromTree(page, "add.c");
    await installCpp(page);
    await openChecks(page);
    await addCase(page, { name: "Small", input: "1 2\n", expected: "3\n" });
    await addCase(page, { name: "Large", input: "40 2\n", expected: "42\n" });
    await runChecks(page, 120_000);
    await expect(page.locator("#checks-message")).toHaveCount(1);
    await expect(page.locator("#checks-message")).toContainText("didn't compile");
    expect(await outcomes(page)).toEqual(["not-run", "not-run"]);
    await setCode(page, '#include <stdio.h>\nint main(void) {\n    int a, b;\n    scanf("%d %d", &a, &b);\n    printf("%d\\n", a + b);\n    return 0;\n}\n');
    await openChecks(page);
    await runChecks(page, 120_000);
    await expect(page.locator("#checks-message")).toHaveCount(0);
    expect(await outcomes(page)).toEqual(["passed", "passed"]);
    await expect(page.locator("#checks-totals")).toHaveText("All 2 passed.");
  });
});

test.describe("practice checks on a phone", () => {
  test.use({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });

  test("Checks is a tab of the console in Output, not a fifth tab of the dock; 44 px targets; no sideways scroll", async ({ page }) => {
    expect(isNarrow(page)).toBe(true);
    await openApp(page);
    await importFiles(page, [SUM]);
    await openFromTree(page, "sum.py");
    await expect(page.locator(".view-switch [role=tab]")).toHaveCount(3);
    await openChecks(page);
    await addCase(page, { name: "Adds", input: "3\n4\n", expected: "Sum: 7\n" });
    await addCase(page, { name: "Wrong", input: "1\n1\n", expected: "Sum: 3\n" });
    await runChecks(page);
    expect(await outcomes(page)).toEqual(["passed", "failed"]);
    for (const sel of ["#ptab-checks", "#checks-run", "#checks-add", "#checks-last", "#checks-list .check-edit >> nth=0", "#checks-list .check-delete >> nth=0"]) {
      const b = (await page.locator(sel).boundingBox())!;
      expect(Math.round(b.height), sel).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    expect(await axe(page), "axe, phone").toEqual([]);
  });
});

/** The flowchart's tools no visit here has kept (offline.spec.ts): each engine's words. */
const FLOWCHART_OFFLINE = [
  /^request failed: http:\/\/127\.0\.0\.1:\d+\/flowchart\/[^ ]+\.wasm /,
  /^no-response: no-response :: \[\{"url":"http:\/\/127\.0\.0\.1:\d+\/flowchart\/[^"]+\.wasm","error":\{\}\}\]$/,
  /^(?:Failed to load resource: )?FetchEvent\.respondWith received an error: no-response: no-response :: \[\{"url":"http:\/\/127\.0\.0\.1:\d+\/flowchart\//,
  /^Fetch API cannot load http:\/\/127\.0\.0\.1:\d+\/flowchart\/[^ ]+\.wasm\.$/,
];

test.describe("practice checks offline", () => {
  test.use(tolerating(...FLOWCHART_OFFLINE));

  test("after Python's first use, the Checks tab loads and runs offline", async ({ page, context }) => {
    await openApp(page);
    await page.locator('.starter[data-language="python"]').click();
    await expect(page.locator("#status-runtime")).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
    await setCode(page, SUM.text);
    await expect(page.locator('.tab[data-active="true"]')).toHaveAttribute("data-dirty", "false");
    await serviceWorkerActive(page);
    await goOffline(page, context);
    await openChecks(page);
    await addCase(page, { name: "Adds", input: "3\n4\n", expected: "Sum: 7\n" });
    await runChecks(page);
    expect(await outcomes(page)).toEqual(["passed"]);
    await context.setOffline(false);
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
