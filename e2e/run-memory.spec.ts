// The run header's memory fact (core/run-memory.ts): a C or C++ program's peak against its 256 MB
// limit, and Python's memory against its own limit. Each figure comes from the worker that ran the
// program, so the page only shows one that can be true.
import type { Page } from "@playwright/test";
import { expect, importFiles, installCpp, openApp, openFromTree, run, test } from "./helpers";

test.use({ serviceWorkers: "block" });
test.setTimeout(240_000);

// Beside the file's name in the run-log header, not in the stages (C2).
const fact = (page: Page) => page.locator("#runlog #run-memory:visible");

/** The megabytes a memory fact names: [used, limit]. */
async function megabytes(page: Page, words: RegExp): Promise<[number, number]> {
  const text = (await fact(page).textContent()) ?? "";
  const m = words.exec(text);
  expect(m, `the memory fact reads "${text}"`).not.toBeNull();
  return [Number(m![1]), Number(m![2])];
}

const SMALL_C = '#include <stdio.h>\nint main(void) {\n    puts("hi");\n    return 0;\n}\n';
// 64 MB, every page written. The pointer is kept in a volatile global: without that the compiler
// removes the malloc and prints 7 from a program that never asked for the memory (seen at first).
const BIG_C = '#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\nchar *volatile held;\nint main(void) {\n    size_t n = 64u * 1024 * 1024;\n    held = malloc(n);\n    if (!held) return 3;\n    memset(held, 7, n);\n    printf("%d\\n", held[n - 1]);\n    return 0;\n}\n';

test("a C program's header names its peak memory of 256 MB, and a program that uses 64 MB more says so", async ({ page }) => {
  await openApp(page);
  await importFiles(page, [{ name: "small.c", text: SMALL_C }, { name: "big.c", text: BIG_C }]);
  await openFromTree(page, "small.c");
  await installCpp(page);
  expect((await run(page, { timeout: 150_000 })).status).toBe("ok");
  const [small, limit] = await megabytes(page, /^peak memory (\d+(?:\.\d)?) MB of (\d+) MB$/);
  expect(limit).toBe(256);
  expect(small).toBeGreaterThan(0);
  expect(small).toBeLessThan(16);

  await openFromTree(page, "big.c");
  const r = await run(page, { timeout: 150_000 });
  expect(r.status, r.output).toBe("ok");
  expect(r.output).toContain("7\n");
  const [big] = await megabytes(page, /^peak memory (\d+(?:\.\d)?) MB of (\d+) MB$/);
  expect(big).toBeGreaterThanOrEqual(small + 64);
  expect(big).toBeLessThanOrEqual(256);
});

test("a Python run's header names Python's memory of its limit, and it grows with what the program holds", async ({ page }) => {
  await openApp(page);
  await importFiles(page, [
    { name: "small.py", text: "print('hi')\n" },
    { name: "big.py", text: "data = bytearray(96 * 1024 * 1024)\ndata[-1] = 7\nprint(data[-1])\n" },
  ]);
  await openFromTree(page, "small.py");
  await expect(page.locator("#status-runtime")).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
  expect((await run(page)).status).toBe("ok");
  const [small, limit] = await megabytes(page, /^Python used (\d+(?:\.\d)?) MB of (\d+) MB$/);
  expect(limit).toBe(512);
  expect(small).toBeGreaterThan(0);

  await openFromTree(page, "big.py");
  const r = await run(page);
  expect(r.status, r.output).toBe("ok");
  const [big] = await megabytes(page, /^Python used (\d+(?:\.\d)?) MB of (\d+) MB$/);
  expect(big).toBeGreaterThanOrEqual(96);
  expect(big).toBeLessThanOrEqual(512);
});

test("a Python program that replaces the interpreter's memory view gets no memory fact, and its run still finishes", async ({ page }) => {
  await openApp(page);
  // The worker reads the figure from an object the program can reach. An empty view reads as 0 bytes.
  const lie = "import js, pyodide_js\npyodide_js._module.HEAPU8 = js.Uint8Array.new(0)\nprint('done')\n";
  await importFiles(page, [{ name: "lie.py", text: lie }]);
  await openFromTree(page, "lie.py");
  await expect(page.locator("#status-runtime")).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
  const r = await run(page);
  expect(r.output).toContain("done");
  await expect(page.locator("#receipt .rl-stage").filter({ hasText: /^Ran / })).toHaveCount(1);
  await expect(fact(page)).toHaveCount(0);
});
