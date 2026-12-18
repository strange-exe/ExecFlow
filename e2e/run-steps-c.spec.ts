// Run with steps for C and C++ (the owner's option 1, 2026-12-17: "trace only on request"). A plain Run
// is never instrumented: the stepper keeps its one sentence, now with a "Run with steps" button. That
// button (or the palette's command; no key) runs the program again with each line recorded, and the
// same stepper as Python's shows it: the gutter's counts, the chart's box and taken arrows, Previous
// and Next with the same keys and announcements. Values are a choice of their own, off by default:
// without them the variables row says so and offers "Run again with values"; the "With values" box
// beside "Run with steps" (or the palette's "Run with steps and values") records the scalar
// variables too, shown in the variables row as Python's are. Wherever values are offered, one
// sentence says a program with a mistake may print something different.
// A traced run keeps Run's time limit (a timeout still shows the steps so far), and a build with
// steps that can't be made runs the program plain with one sentence.
// Guide examples: a representative subset (a counted loop, a loop with an early exit test, a switch,
// nested C++ loops), so each kind of statement the rewrite instruments is checked in the browser;
// all 18 examples' counts are checked against their Python twins in src/runner/cpp-steps-twins.test.ts.
// Every wait is on a state attribute (#run-steps data-state / data-step, #app data-runs).
import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, importFiles, installCpp, openApp, openFromTree, openInputBox, run, showChart, test, tolerating } from "./helpers";

test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
test.setTimeout(240_000);

const TIMES = String.fromCodePoint(0xd7);
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const OFFER = "Runs the program again and records each step, so it can be slower.";
const VALUES_NOTE = "Values weren't recorded for this run.";
const CAVEAT = "With values, a program with a mistake (a variable used before it's set, a number too big for its type) may print something different from Run.";
const NOT_SET = " (not set yet)";
const valuesBox = (page: Page) => page.getByRole("checkbox", { name: "With values" });
/** The variables row's chips as "name = value" (their visible text, the hidden ", changed" left out). */
const chips = (page: Page) =>
  page.locator("#run-vars .run-var").evaluateAll((els) => els.map((e) => `${e.querySelector(".run-var-name")?.textContent} = ${e.querySelector(".run-var-value")?.textContent}`).sort());

const steps = (page: Page) => page.locator("#run-steps");
const view = (page: Page) => page.locator(".fc-view").first();
const offer = (page: Page) => page.locator("#run-with-steps");
const example = (file: string) => readFileSync(`src/pages/examples/${file}`, "utf8");

/** The gutter's counts, top to bottom (lines that ran so far). */
const gutterCounts = (page: Page) =>
  page
    .locator(".ce-run-counts .cm-gutterElement")
    .evaluateAll((els) => els.filter((e) => getComputedStyle(e).visibility !== "hidden").map((e) => (e.textContent ?? "").trim()).filter(Boolean));
const counted = (counts: number[]) => counts.map((n) => `${TIMES}${n}`);

/** Imports `files`, opens the first with its chart drawn, and makes sure the C/C++ pack is there. */
async function openC(page: Page, files: { name: string; text: string }[]) {
  await openApp(page);
  await importFiles(page, files);
  await openFromTree(page, files[0].name);
  await showChart(page);
  await expect(view(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await installCpp(page);
}

/** Gives the program its input first (the Input box), as a student does for a guide example. */
async function giveInput(page: Page, text: string) {
  await openInputBox(page);
  await page.locator("#stdin").fill(text);
}

/** Presses "Run with steps" and resolves once that run has finished: its status and the console. */
async function runWithSteps(page: Page, timeout = 150_000) {
  await expect(page.locator("#app")).toHaveAttribute("data-runnable", "true");
  const runs = Number((await page.locator("#app").getAttribute("data-runs")) ?? 0);
  await offer(page).click();
  await expect(page.locator("#app")).toHaveAttribute("data-runs", String(runs + 1), { timeout });
  return { status: await page.locator("#receipt").getAttribute("data-status"), output: (await page.locator("#console").textContent()) ?? "" };
}

test.describe("Run with steps (C and C++)", () => {
  test("a plain Run keeps the sentence; Run with steps steps the code, the chart and the gutter like Python's", async ({ page }) => {
    await openC(page, [{ name: "lp-for-c.c", text: example("lp-for-c.c") }]);
    await giveInput(page, example("lp-for-c.stdin"));
    // Before any run: the sentence and the button, no stepper, no column taken from the code.
    await expect(steps(page)).toHaveAttribute("data-state", "words");
    await expect(page.locator("#run-steps .run-steps-words")).toHaveText(OFFER);
    await expect(offer(page)).toHaveText("Run with steps");
    await expect(page.locator("#run-steps .run-stepper")).toBeHidden();
    expect((await page.locator(".ce-run-counts").boundingBox())?.width ?? 0).toBe(0);

    // A plain Run is never traced: the same sentence after it, no counts, a plain chart.
    const plain = await run(page, { timeout: 150_000 });
    expect(plain.status, plain.output).toBe("ok");
    expect(plain.output).toContain("7 x 10 = 70");
    await expect(steps(page)).toHaveAttribute("data-state", "words");
    await expect(offer(page)).toBeVisible();
    expect(await gutterCounts(page)).toEqual([]);
    await expect(view(page)).toHaveAttribute("data-trace", "none");

    // Run with steps: the same output, then the stepper at the end of the run.
    const traced = await runWithSteps(page);
    expect(traced.status, traced.output).toBe("ok");
    expect(traced.output).toContain("7 x 10 = 70");
    await expect(steps(page)).toHaveAttribute("data-state", "steps", { timeout: 30_000 });
    // Start, 25 line events (4, 5, 6, the test 11 times, the body 10 times, the return line) and the return.
    await expect(steps(page)).toHaveAttribute("data-total", "27");
    await expect(steps(page)).toHaveAttribute("data-step", "26");
    await expect(page.locator("#step-count")).toHaveText("step 26 / 26");
    expect(await gutterCounts(page)).toEqual(counted([1, 1, 1, 11, 10, 1]));
    await expect(view(page)).toHaveAttribute("data-step", "26");
    await expect(page.locator('.fc-node[data-now="true"]')).toHaveCount(1);
    await expect(page.locator('.fc-node[data-now="true"]')).toHaveAttribute("data-kind", "end");
    // No values unless asked for: one sentence, no items, and the offer with what values change.
    await expect(page.locator("#run-vars")).toBeVisible();
    await expect(page.locator("#run-vars .run-vars-note")).toHaveText(VALUES_NOTE);
    await expect(page.locator("#run-vars .run-var")).toHaveCount(0);
    await expect(page.locator("#run-again-values")).toBeVisible();
    await expect(page.locator("#run-vars-caveat")).toHaveText(CAVEAT);

    // The same keys as Python's: Home is Start, nothing counted or taken.
    await page.locator("#step-next").focus();
    await page.keyboard.press("Home");
    await expect(steps(page)).toHaveAttribute("data-step", "0");
    expect(await gutterCounts(page)).toEqual([]);
    await expect(page.locator('.fc-node[data-now="true"]')).toHaveAttribute("data-kind", "start");
    await expect(page.locator(".fc-stage [data-edge][data-taken]")).toHaveCount(0);
    // Four steps on: the loop's test (line 7) is about to run for the first time.
    for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
    await expect(steps(page)).toHaveAttribute("data-step", "4");
    await expect(page.locator(".cm-line.ce-run-now")).toHaveText("    for (int i = 1; i <= 10; i++) {");
    expect(await gutterCounts(page)).toEqual(counted([1, 1, 1, 1]));
    await expect(page.locator('.fc-node[data-now="true"]')).toHaveCount(1);
    expect(await page.locator(".fc-stage g[data-edge][data-taken]").count()).toBeGreaterThanOrEqual(3);
    // The button steps too, and the live region says where the keys stopped.
    await page.locator("#step-prev").click();
    await expect(steps(page)).toHaveAttribute("data-step", "3");
    await page.locator("#step-prev").focus();
    await page.keyboard.press("End");
    await expect(steps(page)).toHaveAttribute("data-step", "26");
    await expect(page.locator("#step-said")).toHaveAttribute("role", "status");
    await expect(page.locator("#step-said")).toHaveText(/^Step 26 of 26\b/);

    const axe = (await new AxeBuilder({ page }).include("#run-steps").include("#run-vars").withTags(AXE_TAGS).analyze()).violations;
    expect(axe.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

    // A plain Run afterwards drops the steps: back to the sentence and the button.
    const again = await run(page, { timeout: 150_000 });
    expect(again.status, again.output).toBe("ok");
    await expect(steps(page)).toHaveAttribute("data-state", "words");
    await expect(offer(page)).toBeVisible();
    expect(await gutterCounts(page)).toEqual([]);
    await expect(page.locator("#run-vars")).toBeHidden();
  });

  test("the sentence and the button sit in an accessible strip", async ({ page }) => {
    await openC(page, [{ name: "loop.c", text: '#include <stdio.h>\nint main(void) {\n    for (int i = 0; i < 3; i++) printf("%d\\n", i);\n    return 0;\n}\n' }]);
    await expect(steps(page)).toHaveAttribute("data-state", "words");
    const axe = (await new AxeBuilder({ page }).include("#run-steps").withTags(AXE_TAGS).analyze()).violations;
    expect(axe.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    const box = (await offer(page).boundingBox())!;
    expect(box.height, "a 24 px target").toBeGreaterThanOrEqual(24);
  });

  // The counts the compiled rewrite gives (src/runner/cpp-steps.test.ts runs the same examples in Node).
  const GUIDE: { file: string; stdin: string; out: string; total: number; counts: number[] }[] = [
    // An early-exit test in a loop and two ifs: 9 tests of i * i <= n, 8 of n % i.
    { file: "fe-prime-c.c", stdin: "fe-prime-c.stdin", out: "97 is prime", total: 26, counts: [1, 1, 1, 1, 9, 8, 1, 1, 1] },
    // A switch: only the taken case's line and the jump to its end.
    { file: "ie-switch-c.c", stdin: "ie-switch-c.stdin", out: "40", total: 9, counts: [1, 1, 1, 1, 1, 1, 1] },
    // Nested C++ for loops (no input).
    { file: "fc-nested.cpp", stdin: "", out: "3 6 9", total: 31, counts: [4, 12, 9, 3, 1] },
  ];
  for (const ex of GUIDE) {
    test(`guide example ${ex.file}: the run's steps and counts`, async ({ page }) => {
      await openC(page, [{ name: ex.file, text: example(ex.file) }]);
      if (ex.stdin) await giveInput(page, example(ex.stdin));
      const r = await runWithSteps(page);
      expect(r.status, r.output).toBe("ok");
      expect(r.output).toContain(ex.out);
      await expect(steps(page)).toHaveAttribute("data-state", "steps", { timeout: 30_000 });
      await expect(steps(page)).toHaveAttribute("data-total", String(ex.total));
      expect(await gutterCounts(page)).toEqual(counted(ex.counts));
    });
  }

  test("the palette's Run with steps (no key) runs a C++ file with steps", async ({ page }) => {
    await openC(page, [{ name: "fc-nested.cpp", text: example("fc-nested.cpp") }]);
    await expect(page.locator("#app")).toHaveAttribute("data-runnable", "true");
    const runs = Number((await page.locator("#app").getAttribute("data-runs")) ?? 0);
    await page.locator(".cm-content").click();
    await page.keyboard.press("F1");
    await expect(page.locator("dialog#palette")).toHaveAttribute("data-state", "ready");
    await page.keyboard.type("Run with steps");
    const option = page.locator('#palette-list [role=option][data-command="run-steps"]');
    await expect(option).toHaveAttribute("aria-selected", "true");
    await expect(option.locator("kbd")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(page.locator("#app")).toHaveAttribute("data-runs", String(runs + 1), { timeout: 150_000 });
    await expect(steps(page)).toHaveAttribute("data-state", "steps", { timeout: 30_000 });
    await expect(steps(page)).toHaveAttribute("data-total", "31");
  });

  test("two C files in one folder: main's steps, the other file runs untraced", async ({ page }) => {
    await openC(page, [
      { name: "main.c", text: '#include <stdio.h>\n#include "util.h"\nint main(void) {\n    int a = twice(4);\n    int b = half(8);\n    printf("%d %d\\n", a, b);\n    return 0;\n}\n' },
      { name: "util.h", text: "int twice(int x);\nint half(int x);\n" },
      { name: "util.c", text: '#include "util.h"\nint twice(int x) { return x * 2; }\nint half(int x) { return x / 2; }\n' },
    ]);
    const r = await runWithSteps(page);
    expect(r.status, r.output).toBe("ok");
    expect(r.output).toContain("8 4");
    await expect(steps(page)).toHaveAttribute("data-state", "steps", { timeout: 30_000 });
    // Start, lines 4 to 7, the return.
    await expect(steps(page)).toHaveAttribute("data-total", "6");
    expect(await gutterCounts(page)).toEqual(counted([1, 1, 1, 1]));
  });

  test("a traced run that passes the time limit: it says the traced run is slower and keeps the steps so far", async ({ page }) => {
    await openC(page, [{ name: "spin.c", text: "int main(void) {\n    volatile unsigned long n = 0;\n    for (;;) n++;\n}\n" }]);
    await page.locator("#settings-button").click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByLabel("Time limit (seconds)").fill("2");
    await settings.getByLabel("Time limit (seconds)").press("Tab");
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    const r = await runWithSteps(page);
    expect(r.status).toBe("timeout");
    expect(r.output).toContain("with steps on");
    expect(r.output).toContain("try a smaller input");
    await expect(steps(page)).toHaveAttribute("data-state", "steps", { timeout: 30_000 });
    expect(Number(await steps(page).getAttribute("data-total"))).toBeGreaterThan(1000);
  });

  test("With values: off by default, a checkbox with its sentence; ticked, the variables row shows each step's values", async ({ page }) => {
    await openC(page, [{ name: "lp-for-c.c", text: example("lp-for-c.c") }]);
    await giveInput(page, example("lp-for-c.stdin"));
    await expect(steps(page)).toHaveAttribute("data-state", "words");
    // Off by default; its sentence shows only once it is ticked, and describes the box either way.
    await expect(valuesBox(page)).toBeVisible();
    await expect(valuesBox(page)).not.toBeChecked();
    await expect(page.locator("#run-steps-caveat")).toBeHidden();
    await expect(valuesBox(page)).toHaveAccessibleDescription(CAVEAT);
    const label = (await page.locator("#run-steps .run-steps-values").boundingBox())!;
    expect(label.height, "a 24 px target").toBeGreaterThanOrEqual(24);
    // The keyboard: Tab from "Run with steps" reaches it, Space ticks it.
    await offer(page).focus();
    await page.keyboard.press("Tab");
    await expect(valuesBox(page)).toBeFocused();
    await page.keyboard.press("Space");
    await expect(valuesBox(page)).toBeChecked();
    await expect(page.locator("#run-steps-caveat")).toBeVisible();
    await expect(page.locator("#run-steps-caveat")).toHaveText(CAVEAT);
    const axeWords = (await new AxeBuilder({ page }).include("#run-steps").withTags(AXE_TAGS).analyze()).violations;
    expect(axeWords.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

    const r = await runWithSteps(page);
    expect(r.status, r.output).toBe("ok");
    expect(r.output).toContain("7 x 10 = 70");
    await expect(steps(page)).toHaveAttribute("data-state", "steps", { timeout: 30_000 });
    await expect(steps(page)).toHaveAttribute("data-total", "27");
    await expect(page.locator("#run-vars")).toHaveAttribute("data-values", "all");
    await expect(page.locator("#run-again-values")).toBeHidden();
    // Step 2 (line 5): n is declared but not set yet. Step 4 (the loop's first test): n read by
    // scanf, i set by the loop. Step 6 (the second test, after i++): i changed, with its mark; step
    // 7 (the body) changes nothing.
    await page.locator("#step-next").focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(steps(page)).toHaveAttribute("data-step", "2");
    const before = await chips(page);
    expect(before).toHaveLength(1);
    expect(before[0].startsWith("n = ") && before[0].endsWith(NOT_SET)).toBe(true);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(steps(page)).toHaveAttribute("data-step", "4");
    expect(await chips(page)).toEqual(["i = 1", "n = 7"]);
    for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowRight");
    await expect(steps(page)).toHaveAttribute("data-step", "6");
    expect(await chips(page)).toEqual(["i = 2", "n = 7"]);
    await expect(page.locator('#run-vars .run-var[data-changed="true"] .run-var-name')).toHaveText("i");
    await expect(page.locator('#run-vars .run-var[data-changed="true"] .visually-hidden')).toHaveText(", changed");
    await page.keyboard.press("ArrowRight");
    await expect(steps(page)).toHaveAttribute("data-step", "7");
    expect(await chips(page)).toEqual(["i = 2", "n = 7"]);
    await expect(page.locator('#run-vars .run-var[data-changed="true"]')).toHaveCount(0);
    await expect(page.locator("#run-vars ul")).toHaveAttribute("aria-label", "Variables");
    const axe = (await new AxeBuilder({ page }).include("#run-steps").include("#run-vars").withTags(AXE_TAGS).analyze()).violations;
    expect(axe.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });

  test("without values, Run with steps builds the program as before: the guide's scanf mistake prints what Run prints", async ({ page }) => {
    // scanf("%d", age) with age never set: what it prints depends on where age lives, so a build
    // that kept variables in memory (as values do) would print something else.
    await openC(page, [{ name: "c-amp.c", text: example("c-amp.c") }]);
    await giveInput(page, example("c-amp.stdin"));
    const plain = await run(page, { timeout: 150_000 });
    await expect(valuesBox(page)).not.toBeChecked();
    const traced = await runWithSteps(page);
    expect(traced.status).toBe(plain.status);
    const said = (out: string) => /Next year you will be (-?\d+)/.exec(out)?.[1];
    expect(said(plain.output)).toBeDefined();
    expect(said(traced.output)).toBe(said(plain.output));
    await expect(page.locator("#run-vars .run-vars-note")).toHaveText(VALUES_NOTE);
  });

  test("Run again with values from the variables row; values are text only, control characters escaped", async ({ page }) => {
    // A char holding a control character and one holding '<': both are shown as C writes them, as text.
    const src = "#include <stdio.h>\nint main(void) {\n    char bell = 7;\n    char lt = '<';\n    int sum = bell + lt;\n    printf(\"%d\\n\", sum);\n    return 0;\n}\n";
    await openC(page, [{ name: "chars.c", text: src }]);
    const r = await runWithSteps(page);
    expect(r.status, r.output).toBe("ok");
    await expect(page.locator("#run-vars .run-vars-note")).toHaveText(VALUES_NOTE);
    const runs = Number((await page.locator("#app").getAttribute("data-runs")) ?? 0);
    await page.locator("#run-again-values").click();
    await expect(page.locator("#app")).toHaveAttribute("data-runs", String(runs + 1), { timeout: 150_000 });
    await expect(steps(page)).toHaveAttribute("data-state", "steps", { timeout: 30_000 });
    await expect(page.locator("#run-vars")).toHaveAttribute("data-values", "all");
    // The last step (the call returned) shows the last line's values.
    expect(await chips(page)).toEqual(["bell = '\\a'", "lt = '<'", "sum = 67"]);
    await expect(page.locator("#run-vars img, #run-vars script")).toHaveCount(0);
    // The choice holds: back at the sentence, the box is ticked.
    const plain = await run(page, { timeout: 150_000 });
    expect(plain.status, plain.output).toBe("ok");
    await expect(steps(page)).toHaveAttribute("data-state", "words");
    await expect(valuesBox(page)).toBeChecked();
  });

  test("the palette's Run with steps and values (no key)", async ({ page }) => {
    await openC(page, [{ name: "fc-nested.cpp", text: example("fc-nested.cpp") }]);
    await expect(page.locator("#app")).toHaveAttribute("data-runnable", "true");
    const runs = Number((await page.locator("#app").getAttribute("data-runs")) ?? 0);
    await page.locator(".cm-content").click();
    await page.keyboard.press("F1");
    await expect(page.locator("dialog#palette")).toHaveAttribute("data-state", "ready");
    await page.keyboard.type("Run with steps and values");
    const option = page.locator('#palette-list [role=option][data-command="run-steps-values"]');
    await expect(option).toHaveAttribute("aria-selected", "true");
    await expect(option.locator("kbd")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(page.locator("#app")).toHaveAttribute("data-runs", String(runs + 1), { timeout: 150_000 });
    await expect(steps(page)).toHaveAttribute("data-state", "steps", { timeout: 30_000 });
    await expect(steps(page)).toHaveAttribute("data-total", "31");
    await expect(page.locator("#run-vars")).toHaveAttribute("data-values", "all");
  });

  test.describe("when the grammar for steps can't be fetched", () => {
    // The one request this test makes fail on purpose (each engine words the failure its own way).
    test.use(tolerating(/^request failed: http:\/\/127\.0\.0\.1:\d+\/flowchart\/[^/]+\/tree-sitter-c\.wasm /));

    test("a build with steps that can't be made: the program runs plain, with one sentence", async ({ page }) => {
      await openC(page, [{ name: "lp-for-c.c", text: example("lp-for-c.c") }]);
      await giveInput(page, example("lp-for-c.stdin"));
      // The chart has its grammar; the compiler worker's own copy (fetched only for steps) fails.
      await page.context().route("**/flowchart/**/tree-sitter-c.wasm", (route) => route.abort());
      const r = await runWithSteps(page);
      expect(r.status, r.output).toBe("ok");
      expect(r.output).toContain("7 x 10 = 70");
      await expect(page.locator('#console [data-stream="note"]')).toContainText("Steps aren't available for this program, so it ran without them.");
      await expect(steps(page)).toHaveAttribute("data-steps-unavailable", /grammar/);
      await expect(steps(page)).toHaveAttribute("data-state", "words");
      expect(await gutterCounts(page)).toEqual([]);
    });
  });
});
