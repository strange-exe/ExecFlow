/// <reference types="node" />
// Every C and C++ example (the guide pages' and "New from example"'s), built and run plain and with
// steps, with and without values. Each check compiles every example twice in the app's vendored
// clang, about a minute in all, and vitest runs the tests of one file one after another: so each
// check is split in parts, one test file a part (cpp-steps-examples-*.test.ts,
// cpp-steps-values-examples-*.test.ts), which vitest runs side by side. Example i goes to part
// (i mod parts) + 1, so the parts together take every example exactly once.
import { expect, it } from "vitest";
import { EXAMPLES as PAGE_EXAMPLES } from "../../pages/examples";
import { EXAMPLES as UI_EXAMPLES } from "../../ui/examples";
import { build, example, exampleStdin, runWasm, withClang } from "./clang-node";

export interface ExampleProgram {
  id: string;
  name: string;
  text: string;
  stdin: string;
  /** The chart the guide page draws (pages only). */
  chart?: string;
}

export const EXAMPLE_PROGRAMS: ExampleProgram[] = [
  ...Object.entries(PAGE_EXAMPLES)
    .filter(([, e]) => /\.(c|cpp)$/.test(e.name))
    .map(([id, e]) => ({ id, name: e.name, text: example(id + (e.name.endsWith(".cpp") ? ".cpp" : ".c")), stdin: exampleStdin(id), ...(e.chart ? { chart: e.chart } : {}) })),
  ...UI_EXAMPLES.filter((e) => /\.(c|cpp)$/.test(e.name)).map((e) => ({ id: `new:${e.name}`, name: e.name, text: e.code, stdin: e.input.join("\n") })),
];

/** The guide pages' 18 C and C++ flowchart examples (the design study's list). */
export const CHART18 = ["fc-ifelse", "fc-nested", "fe-largest-c", "fe-fact-c", "fe-fib-c", "fe-reverse-c", "lp-for-c", "lp-while-c", "lp-do-c", "lp-nested-c", "lp-jump-c",
  "ie-if-c", "ie-ifelse-c", "ie-ladder-c", "ie-nested-c", "ie-switch-c", "ie-fall-c", "ie-dangling-c"];

/** Part `n` (from 1) of `parts`: every parts-th item, starting at index n - 1. */
export function part<T>(list: readonly T[], n: number, parts: number): T[] {
  return list.filter((_, i) => i % parts === n - 1);
}

/** More than 25 examples build in all (the checks' floor before the split), shared out by part. */
const builtFloor = (parts: number) => Math.floor(25 / parts);

const withCompiler = withClang ? it : it.skip;

const ascii = (t: string) => [...t].every((ch) => { const c = ch.codePointAt(0)!; return (c >= 32 && c < 127) || c === 0x2026; });

/** cpp-steps.test.ts's check: every example but the 18 chart ones builds with steps and prints the same. */
export function stepsExamplesCheck(n: number, parts: number): void {
  withCompiler(`every other C and C++ example that builds also builds with steps and prints the same (part ${n} of ${parts})`, async () => {
    let built = 0;
    for (const p of part(EXAMPLE_PROGRAMS.filter((x) => !CHART18.includes(x.id)), n, parts)) {
      const plain = await build({ files: [[p.name, p.text]] });
      if (!plain.ok) continue; // a mistake on purpose (c-semicolon, c-undeclared, ...): Run shows it, steps never start
      built++;
      const traced = await build({ files: [[p.name, p.text]], steps: true });
      expect(traced.ok, `${p.id}\n${traced.text}`).toBe(true);
      const a = runWasm(plain.wasm!, p.stdin);
      const b = runWasm(traced.wasm!, p.stdin, traced.steps);
      expect(b.stdout, p.id).toBe(a.stdout);
      expect(b.exit, p.id).toBe(a.exit);
      expect(b.crash, p.id).toBe(a.crash);
      expect(b.trace, p.id).toBeDefined();
    }
    expect(built).toBeGreaterThan(builtFloor(parts));
  }, 900_000);
}

/** cpp-steps-values.test.ts's check: every example builds with values and prints the same. */
export function valuesExamplesCheck(n: number, parts: number): void {
  withCompiler(`every C and C++ example that builds builds with values, and prints the same unless it has a mistake that reads memory nobody set (part ${n} of ${parts})`, async () => {
    const mine = part(EXAMPLE_PROGRAMS, n, parts);
    let built = 0;
    const differ: string[] = [];
    for (const p of mine) {
      const plain = await build({ files: [[p.name, p.text]] });
      if (!plain.ok) continue; // a mistake on purpose: Run shows it
      built++;
      const b = await build({ files: [[p.name, p.text]], steps: true, values: true });
      expect(b.ok, `${p.id}\n${b.text}`).toBe(true);
      const x = runWasm(plain.wasm!, p.stdin);
      const y = runWasm(b.wasm!, p.stdin, b.steps);
      if (y.stdout !== x.stdout || y.exit !== x.exit || y.crash !== x.crash) differ.push(p.id);
      expect(y.trace?.values, p.id).toBeDefined();
      for (const t of y.trace!.values!.texts) expect(ascii(t), `${p.id}: ${t}`).toBe(true);
    }
    expect(built).toBeGreaterThan(builtFloor(parts));
    // The one that differs is the guide's "forgot the &" mistake: scanf("%d", age) with age never
    // set, which is why the control says a program with a mistake may print something else.
    expect(differ).toEqual(mine.some((p) => p.id === "c-amp") ? ["c-amp"] : []);
  }, 900_000);
}
