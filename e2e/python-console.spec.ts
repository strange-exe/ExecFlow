// The Python console (Developer profile): the console's Console tab (src/ui/console-view.ts) and the
// palette's "Open the Python console". Its interpreter is its own worker, under the same lockdown
// and limits as a run; Run and the editor's checks never see its names. A Learner sees nothing of it.
import AxeBuilder from "@axe-core/playwright";
import type { BrowserContext, Page } from "@playwright/test";
import { expect, importFiles, isNarrow, openApp, openFromTree, reloadApp, run, showPanel, test, tolerating, treeItem } from "./helpers";

test.setTimeout(240_000);

const INSTALL_NOTE = "The console can't install packages: it has Python's standard library, numpy and pandas.";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const view = (page: Page) => page.locator("#python-console");
const field = (page: Page) => page.locator("#pyc-input");
const logText = async (page: Page) => (await page.locator("#pyc-log").textContent()) ?? "";

/**
 * Opens the app under the Developer profile (with any other settings given), with `files` imported
 * and the first one open (an empty workspace shows no console).
 */
async function developer(page: Page, extra: Record<string, unknown> = {}, files = [{ name: "scratch.py", text: "x = 1\n" }]) {
  await openApp(page);
  await page.evaluate((x) => localStorage.setItem("codeeditor:settings", JSON.stringify({ profile: "developer", ...x })), extra);
  await reloadApp(page);
  await importFiles(page, files);
  await openFromTree(page, files[0].name);
}

async function openConsole(page: Page) {
  await showPanel(page, "console");
  await expect(view(page)).toBeVisible();
}

/** Types `text` into the console and presses Enter; resolves with how the input ended. */
async function enter(page: Page, text: string, timeout = 120_000) {
  const before = Number((await view(page).getAttribute("data-inputs")) ?? 0);
  await field(page).fill(text);
  await field(page).press("Enter");
  await expect(view(page)).toHaveAttribute("data-inputs", String(before + 1), { timeout });
  await expect(view(page)).not.toHaveAttribute("data-state", /^(running|booting|waiting)$/);
  return view(page).getAttribute("data-outcome");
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

/** Counts app chunks fetched, and those that are the console's (its field's id is in it). */
function chunks(page: Page) {
  const reads: Promise<boolean>[] = [];
  page.on("response", (r) => {
    if (!/^\/assets\/[^/]+\.js$/.test(new URL(r.url()).pathname) || r.status() !== 200) return;
    reads.push(r.body().then((b) => b.toString("utf8").includes("pyc-input"), () => false));
  });
  return { count: () => reads.length, console: async () => (await Promise.all(reads)).filter(Boolean).length };
}

/** Every request for Python's runtime (the loader, the wasm, the standard library) from now on. */
function pythonRequests(context: BrowserContext) {
  const seen: string[] = [];
  context.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith("/pyodide/")) seen.push(path);
  });
  return seen;
}

const visibleTabs = (page: Page) =>
  page.locator('#panel [role=tablist][aria-label="Panel"] [role=tab]').evaluateAll((tabs) => tabs.filter((t) => !(t as HTMLElement).hidden).map((t) => t.id));

test.describe("the Python console", () => {
  test.use({ serviceWorkers: "block" });

  test("a Learner has no console: no tab, no command, no chunk, the same panel", async ({ page }) => {
    const loaded = chunks(page);
    await openApp(page);
    await importFiles(page, [{ name: "a.py", text: "print(1)\n" }]);
    await openFromTree(page, "a.py");
    await expect(page.locator("#ptab-console")).toBeHidden();
    await expect(page.locator("#panel-console")).toBeHidden();
    expect(await visibleTabs(page)).not.toContain("ptab-console");
    expect(await page.locator("#panel-toggle").getAttribute("aria-controls")).not.toContain("panel-console");
    expect(await command(page, "Open the Python console", "python-console"), "the palette offers no console").toBe(false);
    // Arrow keys round the panel's tabs never land on it.
    await page.locator("#ptab-output").click();
    await page.locator("#ptab-output").press("End");
    await expect(page.locator("#ptab-console")).not.toBeFocused();
    await page.waitForTimeout(500);
    expect(await loaded.console(), "console chunks fetched").toBe(0);
    expect(loaded.count(), "the check saw the app's chunks").toBeGreaterThan(0);
  });

  test("typing Python: values echoed as repr, unfinished input continues, Shift+Enter adds a line, Up recalls, tracebacks as Python's", async ({ page, context }) => {
    const python = pythonRequests(context);
    // A text file: opening a Python file would start Run's Python, which isn't the console's doing.
    await developer(page, {}, [{ name: "notes.txt", text: "notes\n" }]);
    // The tab comes after Checks; opening it starts nothing.
    expect(await visibleTabs(page)).toEqual(expect.arrayContaining(["ptab-checks", "ptab-console"]));
    const tabs = await visibleTabs(page);
    expect(tabs.indexOf("ptab-console")).toBe(tabs.indexOf("ptab-checks") + 1);
    await openConsole(page);
    await expect(view(page)).toHaveAttribute("data-state", "idle");
    await expect(page.locator("#pyc-start")).toBeVisible();
    await page.waitForTimeout(1500);
    expect(python, "opening the tab downloads nothing").toEqual([]);
    // A labelled multi-line field, and a log that announces only what is added.
    await expect(page.getByRole("textbox", { name: "Python input" })).toBeVisible();
    expect(await field(page).evaluate((el) => el.tagName)).toBe("TEXTAREA");
    await expect(page.locator("#pyc-log")).toHaveAttribute("role", "log");

    expect(await enter(page, "1 + 2")).toBe("ok");
    expect(python.length, "the first input starts Python").toBeGreaterThan(0);
    expect(await logText(page)).toContain(">>> 1 + 2\n3\n");
    expect(await enter(page, "'hi' * 2")).toBe("ok");
    expect(await logText(page)).toContain("'hihi'\n");
    // Unfinished: the next line, indented after a colon.
    expect(await enter(page, "def twice(n):")).toBe("more");
    await expect(field(page)).toHaveValue("def twice(n):\n    ");
    await page.keyboard.type("return n * 2");
    await field(page).press("Enter");
    await expect(field(page)).toHaveValue("def twice(n):\n    return n * 2\n    ");
    const n = Number(await view(page).getAttribute("data-inputs"));
    await field(page).press("Enter");
    await expect(view(page)).toHaveAttribute("data-inputs", String(n + 1));
    await expect(view(page)).toHaveAttribute("data-outcome", "ok");
    await expect(field(page)).toHaveValue("");
    expect(await enter(page, "twice(21)")).toBe("ok");
    expect(await logText(page)).toContain("42\n");
    // An open bracket continues too.
    expect(await enter(page, "xs = [1,")).toBe("more");
    await page.keyboard.type("2]");
    await field(page).press("Enter");
    await expect(view(page)).toHaveAttribute("data-outcome", "ok");
    expect(await enter(page, "xs")).toBe("ok");
    expect(await logText(page)).toContain("[1, 2]\n");
    // Shift+Enter always adds a line, even after a complete statement.
    await field(page).fill("a = 1");
    await field(page).press("Shift+Enter");
    await page.keyboard.type("a + 1");
    await expect(field(page)).toHaveValue("a = 1\na + 1");
    const m = Number(await view(page).getAttribute("data-inputs"));
    await field(page).press("Enter");
    await expect(view(page)).toHaveAttribute("data-inputs", String(m + 1));
    expect(await logText(page)).toContain(">>> a = 1\n... a + 1\n2\n");
    // Up and Down recall this session's inputs.
    await field(page).press("ArrowUp");
    await expect(field(page)).toHaveValue("a = 1\na + 1");
    // In a recalled block Up first moves up its lines (as in Python's REPL), then recalls.
    await field(page).press("ArrowUp");
    await expect(field(page)).toHaveValue("a = 1\na + 1");
    await field(page).press("ArrowUp");
    await expect(field(page)).toHaveValue("xs");
    await field(page).press("ArrowDown");
    await expect(field(page)).toHaveValue("a = 1\na + 1");
    await field(page).press("ArrowDown");
    await expect(field(page)).toHaveValue("");
    // A traceback as Python prints it, with none of the console's own frames.
    expect(await enter(page, "def bad():\n    return 1 / 0\n")).toBe("ok");
    expect(await enter(page, "bad()")).toBe("error");
    const text = await logText(page);
    expect(text).toContain("Traceback (most recent call last):");
    expect(text).toMatch(/File "<python-input-\d+>", line 1, in <module>/);
    expect(text).toMatch(/File "<python-input-\d+>", line 2, in bad/);
    expect(text).toContain("ZeroDivisionError: division by zero");
    for (const ours of ["_cc_", "pyodide", "/lib/python", "asyncio", "console.py"]) expect(text, ours).not.toContain(ours);
    // The session goes on after an error.
    expect(await enter(page, "twice(5)")).toBe("ok");
    expect(await logText(page)).toContain("10\n");
    // Tab indents; Escape, then Tab, moves on.
    await field(page).fill("");
    await field(page).press("Tab");
    await expect(field(page)).toHaveValue("    ");
    await field(page).press("Escape");
    await page.keyboard.press("Tab");
    await expect(field(page)).not.toBeFocused();
    // Output stays text: markup is shown, never made into elements.
    expect(await enter(page, "print('<img src=x onerror=window.__pwned=1>')")).toBe("ok");
    expect(await page.locator("#pyc-log img").count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    const axe = await new AxeBuilder({ page }).include("#panel").withTags(AXE_TAGS).analyze();
    expect(axe.violations.map((v) => `${v.id} x${v.nodes.length}: ${v.nodes.map((x) => x.target.join(" ")).join(", ")}`)).toEqual([]);
  });

  test("Stop and Ctrl+C interrupt and keep the session; the time and output limits hold per input; Restart console clears it; installing is refused in one sentence", async ({ page }) => {
    await developer(page, { timeLimitS: 3, outputLimitK: 16 });
    await openConsole(page);
    // Start Python: the clear control, before anything is typed.
    await page.locator("#pyc-start").click();
    await expect(view(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
    await expect(page.locator("#pyc-start")).toBeHidden();
    expect(await enter(page, "kept = 7")).toBe("ok");

    // Ctrl+C in the field interrupts a running input.
    const n = Number(await view(page).getAttribute("data-inputs"));
    await field(page).fill("while True:\n    pass\n");
    await field(page).press("Enter");
    await expect(view(page)).toHaveAttribute("data-state", "running");
    await page.waitForTimeout(300);
    await field(page).press("Control+c");
    await expect(view(page)).toHaveAttribute("data-inputs", String(n + 1), { timeout: 10_000 });
    await expect(view(page)).toHaveAttribute("data-outcome", "stopped");
    expect(await logText(page)).toContain("KeyboardInterrupt");
    expect(await enter(page, "kept")).toBe("ok");
    expect(await logText(page)).toContain("7\n");

    // Stop does the same.
    await field(page).fill("while True:\n    pass\n");
    await field(page).press("Enter");
    await expect(page.locator("#pyc-stop")).toBeVisible();
    await page.locator("#pyc-stop").click();
    await expect(view(page)).toHaveAttribute("data-outcome", "stopped", { timeout: 10_000 });
    expect(await enter(page, "kept + 1")).toBe("ok");
    expect(await logText(page)).toContain("8\n");

    // The time limit (3 s here) is per input; the page stays responsive meanwhile.
    const t0 = Date.now();
    expect(await enter(page, "while True:\n    pass\n", 20_000)).toBe("timeout");
    expect(Date.now() - t0).toBeLessThan(12_000);
    await expect(page.locator('#pyc-log [data-stream="note"]').filter({ hasText: "Time limit reached (3 s per input), so the input was stopped." })).toHaveCount(1);
    expect(await enter(page, "kept")).toBe("ok");

    // The output limit (16 thousand characters here) is per input.
    const before = (await logText(page)).length;
    expect(await enter(page, "while True:\n    print('a' * 100)\n", 30_000)).toBe("output-limit");
    const after = await logText(page);
    expect(after.length - before).toBeLessThan(16 * 1024 + 2000);
    await expect(page.locator('#pyc-log [data-stream="note"]').filter({ hasText: "Output limit reached (16,384 characters per input), so the input was stopped." })).toHaveCount(1);
    expect(await enter(page, "kept")).toBe("ok");

    // Installing: one plain sentence, only when it fails.
    expect(await enter(page, "pip install requests")).toBe("error");
    await expect(page.locator('#pyc-log [data-stream="note"]').filter({ hasText: INSTALL_NOTE })).toHaveCount(1);
    expect(await enter(page, "import micropip")).not.toBe("ok");
    await expect(page.locator('#pyc-log [data-stream="note"]').filter({ hasText: INSTALL_NOTE })).toHaveCount(2);
    expect(await enter(page, "import json")).toBe("ok");
    await expect(page.locator('#pyc-log [data-stream="note"]').filter({ hasText: INSTALL_NOTE })).toHaveCount(2);

    // Restart console: a new session, no names.
    await page.locator("#pyc-restart").click();
    await expect(view(page)).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
    expect(await enter(page, "kept")).toBe("error");
    expect(await logText(page)).toContain("NameError: name 'kept' is not defined");
    // Clear empties the log and keeps the session.
    expect(await enter(page, "again = 1")).toBe("ok");
    await page.locator("#pyc-clear").click();
    expect(await logText(page)).toBe("");
    expect(await enter(page, "again")).toBe("ok");
    expect(await logText(page)).toBe(">>> again\n1\n");
  });

  test("Run file in console keeps the file's names in the session, and Run never sees the console's", async ({ page }) => {
    await developer(page, {}, [
      { name: "shapes.py", text: "def area(r):\n    return 3 * r * r\n\nvalue = area(2)\nprint('ran as', __name__)\n" },
      { name: "check.py", text: "print('console_only' in globals(), 'value' in globals())\n" },
      { name: "boom.py", text: "def go():\n    raise ValueError('nope')\n\ngo()\n" },
    ]);
    await openConsole(page);
    const n = Number(await view(page).getAttribute("data-inputs"));
    await page.locator("#pyc-run-file").click();
    await expect(view(page)).toHaveAttribute("data-inputs", String(n + 1), { timeout: 120_000 });
    await expect(view(page)).toHaveAttribute("data-outcome", "ok");
    expect(await logText(page)).toContain("ran as __main__\n");
    expect(await enter(page, "value")).toBe("ok");
    expect(await enter(page, "area(3)")).toBe("ok");
    expect(await logText(page)).toContain("12\n");
    expect(await logText(page)).toContain("27\n");
    expect(await enter(page, "console_only = True")).toBe("ok");

    // Run is its own interpreter: none of the console's names.
    await openFromTree(page, "check.py");
    const r = await run(page, { timeout: 120_000 });
    expect(r.status, r.output).toBe("ok");
    expect(r.output).toContain("False False");
    // And the console's session is untouched by the run.
    await openConsole(page);
    expect(await enter(page, "console_only and value")).toBe("ok");
    expect(await logText(page)).toContain("12\n");

    // A file's traceback names it as a run does, without the console's frames.
    await openFromTree(page, "boom.py");
    await openConsole(page);
    const k = Number(await view(page).getAttribute("data-inputs"));
    await page.locator("#pyc-run-file").click();
    await expect(view(page)).toHaveAttribute("data-inputs", String(k + 1), { timeout: 60_000 });
    await expect(view(page)).toHaveAttribute("data-outcome", "error");
    const text = await logText(page);
    expect(text).toContain('File "boom.py", line 4, in <module>');
    expect(text).toContain('File "boom.py", line 2, in go');
    expect(text).toContain("ValueError: nope");
    for (const ours of ["_cc_", "pyodide", "/lib/python", "asyncio"]) expect(text, ours).not.toContain(ours);
    expect(await enter(page, "area(1)")).toBe("ok");
  });
});

/** What a program can reach from inside its worker, one line per probe and a digest of every global name. */
const PROBE = [
  "import js, hashlib",
  "def probe(label, fn):",
  "    try:",
  "        fn()",
  "        print(label, 'reachable')",
  "    except BaseException:",
  "        print(label, 'blocked')",
  "probe('fetch', lambda: js.fetch('/index.html'))",
  "probe('fetch-on-prototype', lambda: js.WorkerGlobalScope.prototype.fetch.call)",
  "probe('XMLHttpRequest', lambda: js.XMLHttpRequest.new())",
  "probe('open_url', lambda: __import__('pyodide.http', fromlist=['open_url']).open_url('/index.html'))",
  "probe('WebSocket', lambda: js.WebSocket.new('wss://example.invalid/'))",
  "probe('EventSource', lambda: js.EventSource.new('/'))",
  "probe('indexedDB', lambda: js.indexedDB.open('x'))",
  "probe('IDBFS', lambda: __import__('pyodide_js').FS.filesystems.IDBFS.indexedDB().open)",
  "probe('caches', lambda: js.caches.keys())",
  "probe('storage', lambda: js.navigator.storage.estimate())",
  "probe('locks', lambda: js.navigator.locks.request)",
  "probe('BroadcastChannel', lambda: js.BroadcastChannel.new('x'))",
  "probe('importScripts', lambda: js.importScripts('/x.js'))",
  "probe('Worker', lambda: js.Worker.new('/x.js'))",
  "probe('Function', lambda: js.Function.new('return 1'))",
  // Every name `import js` reaches, on the global and on each prototype it inherits from: the same,
  // or the console reaches more. (Walking with Object.getPrototypeOf from Python fails on the
  // global's proxy, so the prototypes are named.)
  "names = []",
  "for level in ('globalThis', 'DedicatedWorkerGlobalScope', 'WorkerGlobalScope', 'EventTarget', 'Object'):",
  "    try:",
  "        o = js.globalThis if level == 'globalThis' else getattr(js, level).prototype",
  "        names.append(level + ':' + ','.join(sorted(str(x) for x in js.Object.getOwnPropertyNames(o))))",
  "    except Exception as e:",
  "        names.append(level + ': ' + type(e).__name__)",
  "print('globals', len(names), hashlib.sha256('|'.join(names).encode()).hexdigest())",
].join("\n");

/** Python that posts `msg` to the page every way a program can (as e2e/security-sandbox.spec.ts). */
const forge = (msg: unknown) =>
  [
    "import js",
    "def post(text):",
    "    obj = js.JSON.parse(text)",
    "    errors = []",
    "    for how in ('global', 'self', 'reflect'):",
    "        try:",
    "            if how == 'global':",
    "                js.postMessage(obj)",
    "            elif how == 'self':",
    "                js.self.postMessage(obj)",
    "            else:",
    "                js.Reflect.apply(js.DedicatedWorkerGlobalScope.prototype.postMessage, js.globalThis, js.Array.of(obj))",
    "            return how",
    "        except Exception as e:",
    "            errors.append(how + ': ' + str(e))",
    "    raise RuntimeError('; '.join(errors))",
    `post(${JSON.stringify(JSON.stringify(msg))})`,
  ].join("\n");

const probeLines = (text: string) => text.split("\n").filter((l) => /^(\S+ (blocked|reachable)|globals \d+ [0-9a-f]{64})$/.test(l));

test.describe("the console's sandbox is a run's", () => {
  test.use({ serviceWorkers: "block" });

  test("network, storage and the page: everything blocked for a run is blocked for the console, and import js reaches the same globals", async ({ page, context }) => {
    const site = new URL(test.info().project.use.baseURL!).origin;
    const foreign: string[] = [];
    context.on("request", (r) => {
      if (new URL(r.url()).origin !== site && !r.url().startsWith("data:")) foreign.push(r.url());
    });
    await developer(page, {}, [{ name: "probe.py", text: `${PROBE}\n` }]);
    const normal = await run(page, { timeout: 120_000 });
    expect(normal.status, normal.output).toBe("ok");
    const fromRun = probeLines(normal.output);
    expect(fromRun.length).toBe(16);
    for (const line of fromRun.slice(0, 15)) expect(line).toMatch(/ blocked$/);

    await openConsole(page);
    expect(await enter(page, `${PROBE}\n`)).toBe("ok");
    const fromConsole = probeLines(await logText(page));
    expect(fromConsole, "the console reaches exactly what a run reaches").toEqual(fromRun);
    // The same file run in the console: the same again.
    const n = Number(await view(page).getAttribute("data-inputs"));
    await page.locator("#pyc-run-file").click();
    await expect(view(page)).toHaveAttribute("data-inputs", String(n + 1), { timeout: 60_000 });
    expect(probeLines(await logText(page)).slice(16)).toEqual(fromRun);
    expect(foreign).toEqual([]);
  });

  test("the console can't send the page messages: a forged console-done or run result changes nothing", async ({ page }) => {
    await developer(page, { timeLimitS: 4 }, [{ name: "a.py", text: "print(1)\n" }]);
    await openConsole(page);
    expect(await enter(page, "kept = 1")).toBe("ok");
    const forgedDone = { type: "console-done", id: 999, status: "ok", recycle: false };
    expect(await enter(page, `${forge(forgedDone)}\nprint('never shown')\n`)).toBe("error");
    const text = await logText(page);
    expect(text).toContain("RuntimeError");
    for (const how of ["global", "self", "reflect"]) expect(text).toContain(`${how}: `);
    expect(text).not.toContain("never shown\n");
    // A forge followed by a loop: the input still ends at the time limit (no forged "done" got through).
    const code = ["try:", ...forge({ type: "console-done", id: 0, status: "ok", recycle: false }).split("\n").map((l) => `    ${l}`), "except RuntimeError:", "    pass", "while True:", "    pass", ""].join("\n");
    expect(await enter(page, code, 30_000)).toBe("timeout");
    const forgedRun = { type: "done", exitCode: 0, interrupted: false, recycle: false, outOfMemory: false, ms: 1, diagnostics: [], written: [{ path: "ok.txt", text: "x\n" }], writtenSkipped: 0 };
    expect(await enter(page, `${forge(forgedRun)}\n`)).toBe("error");
    expect(await treeItem(page, "ok.txt").count()).toBe(0);
    // The console still answers. (Whether `kept` survived the time limit depends on the interrupt
    // landing within the 1 s grace, which a loaded machine missed once; Stop's test covers that.)
    expect(await enter(page, "6 * 7")).toBe("ok");
    expect(await logText(page)).toContain("42\n");
  });
});

test.describe("phones", () => {
  test.use({ serviceWorkers: "block" });

  test("on a phone the console is the panel's tab, with no new dock tab, and the palette opens it with the caret in its input", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await developer(page);
    expect(isNarrow(page)).toBe(true);
    const dockTabs = await page.locator('[role=tablist][aria-label="View"] [role=tab]').count();
    expect(await command(page, "Open the Python console", "python-console")).toBe(true);
    await expect(page.locator("#ptab-console")).toHaveAttribute("aria-selected", "true");
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toBeVisible();
    expect(await page.locator('[role=tablist][aria-label="View"] [role=tab]').count()).toBe(dockTabs);
    // Touch-size controls.
    for (const id of ["#pyc-start", "#pyc-run-file", "#pyc-clear"]) {
      const box = await page.locator(id).boundingBox();
      expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // Switching to Learner takes the tab away and gives Output the place.
    await page.evaluate(() => localStorage.setItem("codeeditor:settings", JSON.stringify({ profile: "learner" })));
    await reloadApp(page);
    await expect(page.locator("#ptab-console")).toBeHidden();
  });
});

test.describe("offline", () => {
  test.use(
    tolerating(
      /^request failed: http:\/\/127\.0\.0\.1:\d+\/flowchart\/[^ ]+\.wasm /,
      /^no-response: no-response :: \[\{"url":"http:\/\/127\.0\.0\.1:\d+\/flowchart\/[^"]+\.wasm","error":\{\}\}\]$/,
      /^(?:Failed to load resource: )?FetchEvent\.respondWith received an error: no-response: no-response :: \[\{"url":"http:\/\/127\.0\.0\.1:\d+\/flowchart\//,
      /^Fetch API cannot load http:\/\/127\.0\.0\.1:\d+\/flowchart\/[^ ]+\.wasm\.$/,
    ),
  );

  test("once Python has been downloaded, the console works offline", async ({ page, context }) => {
    // Opening a Python file downloads Python (the first use).
    await developer(page);
    await expect(page.locator("#status-runtime")).toHaveAttribute("data-state", "ready", { timeout: 120_000 });
    await expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state ?? "none"), { timeout: 120_000 })
      .toBe("activated");
    await page.waitForLoadState("networkidle");
    await context.setOffline(true);
    await reloadApp(page);
    expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await openConsole(page);
    expect(await enter(page, "sum(range(10))")).toBe("ok");
    expect(await logText(page)).toContain("45\n");
    await context.setOffline(false);
  });
});

test.describe("memory", () => {
  test.use({ serviceWorkers: "block" });

  // performance.measureUserAgentSpecificMemory isn't available to these pages (Chromium refused it
  // with a SecurityError, 2026-12-18), so each interpreter reports its own WebAssembly memory: the
  // bulk of what a second interpreter costs (its worker's JS heap comes on top).
  test("the console's interpreter: its WebAssembly memory beside Run's", async ({ page }) => {
    const HEAP = [
      "import pyodide_js",
      "m = getattr(pyodide_js, '_module', None)",
      "print('heap', m.HEAP8.length if m is not None and hasattr(m, 'HEAP8') else -1)",
    ].join("\n");
    await developer(page, {}, [{ name: "heap.py", text: `${HEAP}\n` }]);
    const r = await run(page, { timeout: 120_000 });
    expect(r.status, r.output).toBe("ok");
    const fromRun = Number(/^heap (-?\d+)$/m.exec(r.output)?.[1] ?? -1);
    await openConsole(page);
    expect(await enter(page, `${HEAP}\n`)).toBe("ok");
    const fromConsole = Number(/^heap (-?\d+)$/m.exec(await logText(page))?.[1] ?? -1);
    const mb = (b: number) => (b / 1048576).toFixed(1);
    const words = `Run's interpreter: ${mb(fromRun)} MB of WebAssembly memory; the console's: ${mb(fromConsole)} MB`;
    test.info().annotations.push({ type: "memory", description: words });
    console.log(`memory (${test.info().project.name}): ${words}`);
    test.skip(fromRun < 0 || fromConsole < 0, "the interpreter's memory isn't readable from Python in this Pyodide");
    expect(fromConsole).toBeGreaterThan(0);
  });
});
