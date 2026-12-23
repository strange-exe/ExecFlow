/// <reference types="node" />
// "Run with steps" for C and C++ (the owner's option 1, 2026-12-17): the rewrite of the run file
// (cpp-steps-rewrite.ts) and the instrumented program, compiled by the app's own vendored clang in
// Node (__fixtures__/clang-node.ts) and run with the app's WASI host and step imports.
//   - The rewrite: no newline added, the original text recoverable from the column map, the codes
//     the charts' own, exact output on small files, and what is left untraced.
//   - Compiled: every C/C++ example on the guide pages and in "New from example" builds with steps
//     and prints exactly what its plain build prints; the trace maps onto its chart.
//   - The hard cases (one program each, expected lines written from the program text), a program in
//     several files, an exception, a crash, the 50,000-event cap and a program that calls the trace
//     imports itself with garbage.
// The compiler tests are skipped locally when the pack or the grammars are missing (npm run
// fetch:clang, scripts/fetch-flowchart-grammars.mjs) and fail in CI, as harness.ts's withPack does.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXAMPLES as PAGE_EXAMPLES } from "../pages/examples";
import { EXAMPLES as UI_EXAMPLES } from "../ui/examples";
import { chartFile, ok, withPack } from "../flowchart/fixtures/harness";
import { traceChart } from "../flowchart/trace";
import type { RunTrace } from "../core/types";
import { build, example, exampleStdin, INIT_SOURCE, LINK_FLAGS, linesByCall, langOf, rewrite, runWasm, withClang } from "./__fixtures__/clang-node";
import { PROGRAM_MEMORY_BYTES } from "./clang-protocol";
import { DEFAULT_BUILD } from "./cpp-build";
import { mapColumn, type StepsUnit } from "./cpp-steps-rewrite";
import { checkTrace, MAX_TRACE_CALLS, TRACE_STEPS } from "./run-trace";

const withGrammars = withPack ? it : it.skip;
const withCompiler = withClang ? it : it.skip;

interface Program {
  id: string;
  name: string;
  text: string;
  stdin: string;
  /** The chart the guide page draws (pages only). */
  chart?: string;
}

const PROGRAMS: Program[] = [
  ...Object.entries(PAGE_EXAMPLES)
    .filter(([, e]) => /\.(c|cpp)$/.test(e.name))
    .map(([id, e]) => ({ id, name: e.name, text: example(id + (e.name.endsWith(".cpp") ? ".cpp" : ".c")), stdin: exampleStdin(id), ...(e.chart ? { chart: e.chart } : {}) })),
  ...UI_EXAMPLES.filter((e) => /\.(c|cpp)$/.test(e.name)).map((e) => ({ id: `new:${e.name}`, name: e.name, text: e.code, stdin: e.input.join("\n") })),
];

/** The guide pages' 18 C and C++ flowchart examples (the design study's list). */
const CHART18 = ["fc-ifelse", "fc-nested", "fe-largest-c", "fe-fact-c", "fe-fib-c", "fe-reverse-c", "lp-for-c", "lp-while-c", "lp-do-c", "lp-nested-c", "lp-jump-c",
  "ie-if-c", "ie-ifelse-c", "ie-ladder-c", "ie-nested-c", "ie-switch-c", "ie-fall-c", "ie-dangling-c"];

/** The original file back from the rewrite: every inserted piece taken out, line by line. */
function unrewrite(unit: StepsUnit): string {
  return unit.text
    .split("\n")
    .map((row, i) => {
      let out = "";
      let from = 0;
      let moved = 0;
      for (const [at, len] of unit.shifts.get(i + 1) ?? []) {
        out += row.slice(from, at + moved);
        from = at + moved + len;
        moved += len;
      }
      return out + row.slice(from);
    })
    .join("\n");
}

describe("run with steps: the rewrite", () => {
  withGrammars("adds no newline, and taking out what it put in gives back every example exactly", async () => {
    expect(PROGRAMS.length).toBeGreaterThan(40);
    for (const p of PROGRAMS) {
      const unit = await rewrite(p.name, p.text);
      expect(unit.text.split("\n").length, p.id).toBe(p.text.split("\n").length);
      expect(unit.lines, p.id).toBe(p.text.split("\n").length);
      expect(unrewrite(unit), p.id).toBe(p.text);
    }
  });

  withGrammars("maps every column of a rewritten line back to the same character, and inserted text to nothing", async () => {
    for (const p of PROGRAMS.filter((x) => ["fe-prime-c", "fc-nested", "ie-dangling-c", "cpp-vector"].includes(x.id))) {
      const unit = await rewrite(p.name, p.text);
      const before = p.text.split("\n");
      const after = unit.text.split("\n");
      for (const [line] of unit.shifts) {
        const seen = new Set<number>();
        for (let col = 1; col <= after[line - 1].length; col++) {
          const was = mapColumn(unit.shifts, line, col);
          if (was === null) continue;
          expect(before[line - 1][was - 1], `${p.id} ${line}:${col}`).toBe(after[line - 1][col - 1]);
          seen.add(was);
        }
        expect(seen.size, `${p.id} line ${line}`).toBe(before[line - 1].length);
      }
    }
  });

  withGrammars("names each function the way its chart does (name and first line), so the trace finds the charts", async () => {
    for (const p of PROGRAMS) {
      const unit = await rewrite(p.name, p.text);
      const charts = (await chartFile(langOf(p.name), p.text)).charts.filter((c) => c.ok).map(ok);
      for (const chart of charts) {
        expect(unit.codes.some((c) => c.name === chart.name && c.line === chart.from), `${p.id}: ${chart.name}`).toBe(true);
      }
    }
  });

  withGrammars("a C file: an entry per function, an event per statement, tests in the conditions, brace-less bodies in braces", async () => {
    const src = ["int main(void) {", "    int s = 0;", "    for (int i = 0; i < 3; i++)", "        s += i;", "    if (s > 2) s = 2; else s = 0;", "    return s;", "}", ""].join("\n");
    const unit = await rewrite("a.c", src);
    expect(unit.text.split("\n")).toEqual([
      "int main(void) {int __ce_f __attribute__((cleanup(__ce_x), unused)) = __ce_e(0);",
      "    __ce_l(2);int s = 0;",
      "    for (int i = 0; (__ce_l(3), i < 3); i++)",
      "        {__ce_l(4);s += i;}",
      "    if ((__ce_l(5), s > 2)) {s = 2;} else {s = 0;}",
      "    __ce_l(6);return s;",
      "}",
      "",
    ]);
    expect(unit.codes).toEqual([{ name: "main", line: 1 }]);
    expect(unit.skipped).toEqual([]);
  });

  withGrammars("a C++ file: the entry is a guard; an else-if with a declaration is wrapped whole, so the else still controls it", async () => {
    const src = ["int f(int v) {", "    if (v > 1) return 1;", "    else if (int w = v * 2) return w;", "    return 0;", "}", ""].join("\n");
    const unit = await rewrite("a.cpp", src);
    expect(unit.text.split("\n")).toEqual([
      "int f(int v) {__ce_guard __ce_f(0);",
      "    if ((__ce_l(2), v > 1)) {return 1;}",
      "    else {__ce_l(3);if (int w = v * 2) {return w;}}",
      "    __ce_l(4);return 0;",
      "}",
      "",
    ]);
  });

  withGrammars("leaves constexpr, consteval, function-try-block and broken functions alone, listed as untraced", async () => {
    const src = [
      "constexpr int sq(int n) { return n * n; }",
      "consteval int cube(int n) { return n * n * n; }",
      "int safe(int v) try { return v; } catch (...) { return 0; }",
      "int broken(void) { int x = ; return x; }",
      "int main() { return sq(2) + cube(1) + safe(1); }",
      "",
    ].join("\n");
    const unit = await rewrite("u.cpp", src);
    // In collectFunctions' order (the order doesn't matter: events name codes by index).
    expect([...unit.codes].sort((a, b) => a.line - b.line)).toEqual([
      { name: "sq", line: 1, untraced: true },
      { name: "cube", line: 2, untraced: true },
      { name: "safe", line: 3, untraced: true },
      { name: "broken", line: 4, untraced: true },
      { name: "main", line: 5 },
    ]);
    expect(unit.skipped.map((s) => s.name).sort()).toEqual(["broken", "cube", "safe", "sq"]);
    // Their lines are exactly as written.
    expect(unit.text.split("\n").slice(0, 4)).toEqual(src.split("\n").slice(0, 4));
  });
});

/** Runs a program plain and with steps; both must build and print the same. */
async function both(files: [string, string][], stdin = "", options?: Parameters<typeof build>[0]["options"]) {
  const plain = await build({ files, options });
  expect(plain.ok, plain.text).toBe(true);
  const traced = await build({ files, options, steps: true });
  expect(traced.ok, traced.text).toBe(true);
  const p = runWasm(plain.wasm!, stdin);
  const t = runWasm(traced.wasm!, stdin, traced.steps);
  expect(t.stdout).toBe(p.stdout);
  expect(t.stderr).toBe(p.stderr);
  expect(t.exit).toBe(p.exit);
  expect(t.crash).toBe(p.crash);
  expect(t.trace).toBeDefined();
  return { plain, traced, p, t, trace: t.trace!, unit: traced.steps! };
}

describe("run with steps: compiled and run", () => {
  withCompiler("the test harness builds the way the worker does (same start-up code and link flags)", () => {
    const worker = readFileSync(join("src", "workers", "clang.worker.ts"), "utf8");
    expect(worker).toContain(`const INIT_SOURCE = \`${INIT_SOURCE}\`;`);
    const flags = /const LINK_FLAGS = \[([\s\S]*?)\];/.exec(worker)![1];
    const listed = [...flags.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(listed).toEqual(LINK_FLAGS);
    // The limit the run header names is the one the linker enforces.
    expect(listed).toContain(`--max-memory=${PROGRAM_MEMORY_BYTES}`);
  });

  withCompiler("the 18 flowchart examples: same output as Run, a full trace, and the chart's path from it", async () => {
    for (const id of CHART18) {
      const p = PROGRAMS.find((x) => x.id === id)!;
      const { trace, unit } = await both([[p.name, p.text]], p.stdin);
      expect(trace.partial, id).toBe(false);
      expect(unit.skipped, id).toEqual([]);
      const chart = ok((await chartFile(langOf(p.name), p.text)).charts.find((c) => c.ok && ok(c).name === p.chart)!);
      const ct = traceChart(chart, trace, false)!;
      expect(ct, id).not.toBeNull();
      expect(ct.calls, id).toBe(1);
      expect(ct.unsure, id).toEqual([]);
      // Into the chart once, and out of it once (a return box or the closing End).
      expect(ct.counts[chart.edges.findIndex((e) => e.from === chart.start)], id).toBe(1);
    }
  }, 600_000);

  withCompiler("every other C and C++ example that builds also builds with steps and prints the same", async () => {
    let built = 0;
    for (const p of PROGRAMS.filter((x) => !CHART18.includes(x.id))) {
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
    expect(built).toBeGreaterThan(25);
  }, 900_000);
});

const C = (body: string) => `#include <stdio.h>\n${body}`;

interface Hard {
  id: string;
  name: string;
  src: string;
  stdin?: string;
  std?: string;
  /** Expected lines of the first call of main (in order; -1 its return). */
  main?: number[];
  check?: (calls: { name: string; lines: number[] }[], trace: RunTrace) => void;
}

// From the design spike (.claude/verify/spike-cpp-trace/RESULTS.md, "Hard cases"): each expected list
// is written from the program text.
const HARD: Hard[] = [
  {
    id: "a macro of several statements under a brace-less if: left alone, no event for it",
    name: "m.c",
    src: C(`#define SWAP(a, b) t = a; a = b; b = t
int main(void) {
    int x = 2, y = 1, t;
    if (x > y)
        SWAP(x, y);
    printf("%d %d\\n", x, y);
    return 0;
}
`),
    main: [4, 5, 7, 8, -1],
  },
  {
    id: "brace-less if, else, for and while bodies",
    name: "b.c",
    src: C(`int main(void) {
    int s = 0;
    for (int i = 0; i < 3; i++)
        s += i;
    while (s > 1)
        s--;
    if (s == 1)
        printf("one\\n");
    else
        printf("other\\n");
    return 0;
}
`),
    main: [3, 4, 5, 4, 5, 4, 5, 4, 6, 7, 6, 7, 6, 8, 9, 12, -1],
  },
  {
    id: "a dangling else follows C, not the indentation",
    name: "d.c",
    stdin: "20\n0\n",
    src: C(`int main(void) {
    int a, t;
    scanf("%d", &a);
    scanf("%d", &t);
    if (a >= 18)
        if (t == 1)
            printf("in\\n");
    else
        printf("no ticket\\n");
    return 0;
}
`),
    main: [3, 4, 5, 6, 7, 10, 11, -1],
  },
  {
    id: "for headers with empty parts; a one-line loop's body shares its test's event",
    name: "f.c",
    src: C(`int main(void) {
    int i = 0;
    for (;;) {
        if (++i == 2) break;
    }
    for (int j = 0;; j++) {
        if (j == 1) break;
    }
    for (; i < 3;) i++;
    return 0;
}
`),
    main: [3, 4, 5, 4, 5, 7, 8, 7, 8, 10, 10, 11, -1],
  },
  {
    id: "switch with a fall-through",
    name: "s.c",
    stdin: "1\n",
    src: C(`int main(void) {
    int c;
    scanf("%d", &c);
    switch (c) {
        case 1:
            printf("Tea\\n");
        case 2:
            printf("Coffee\\n");
            break;
        default:
            printf("none\\n");
    }
    return 0;
}
`),
    main: [3, 4, 5, 7, 9, 14, -1],
  },
  {
    id: "declarations with initialisers, and a second function",
    name: "decl.c",
    src: C(`int twice(int v) { return 2 * v; }
int main(void) {
    int a = twice(2), b = a + 1;
    const char *s = "x";
    printf("%d %d %s\\n", a, b, s);
    return 0;
}
`),
    check: (calls) => {
      expect(calls.map((c) => c.name)).toEqual(["main", "twice"]);
      expect(calls[0].lines).toEqual([4, 5, 6, 7, -1]);
      expect(calls[1].lines).toEqual([2, -1]);
    },
  },
  {
    id: "C89: the prelude is C89-clean",
    name: "decl89.c",
    std: "c89",
    src: C(`int main(void) {
    int a = 1;
    int b = a + 1;
    printf("%d\\n", b);
    return 0;
}
`),
    main: [3, 4, 5, 6, -1],
  },
  {
    id: "the comma operator in a condition and a body",
    name: "comma.c",
    src: C(`int main(void) {
    int i = 0, j = 10;
    while (i++, i < 3)
        j--, j--;
    printf("%d %d\\n", i, j);
    return 0;
}
`),
    main: [3, 4, 5, 4, 5, 4, 6, 7, -1],
  },
  {
    id: "goto and a label",
    name: "g.c",
    src: C(`int main(void) {
    int n = 0;
again:
    n++;
    if (n < 3)
        goto again;
    printf("%d\\n", n);
    return 0;
}
`),
    main: [3, 4, 5, 6, 7, 4, 5, 6, 7, 4, 5, 6, 8, 9, -1],
  },
  {
    id: "a #if block inside a function is one box: nothing inside it is traced",
    name: "pp.c",
    src: C(`#define DEBUG 0
int main(void) {
    int n = 1;
#if DEBUG
    printf("debug %d\\n", n);
#else
    n++;
#endif
    printf("%d\\n", n);
    return 0;
}
`),
    main: [4, 10, 11, -1],
  },
  {
    id: "lambdas (C++): their bodies are not traced",
    name: "lam.cpp",
    src: `#include <cstdio>
int main() {
    int total = 0;
    auto add = [&](int v) {
        total += v;
        if (v > 1) {
            total += 100;
        }
    };
    add(1);
    add(2);
    std::printf("%d\\n", total);
    return 0;
}
`,
    main: [3, 4, 10, 11, 12, 13, -1],
  },
  {
    id: "a template (C++): one code, each instantiation's call counted on it",
    name: "tpl.cpp",
    src: `#include <cstdio>
template <class T> T biggest(T a, T b) {
    if (a > b) {
        return a;
    }
    return b;
}
int main() {
    std::printf("%d %g\\n", biggest(3, 7), biggest(2.5, 1.5));
    return 0;
}
`,
    check: (calls, trace) => {
      expect(trace.codes.map((c) => c.name).sort()).toEqual(["biggest", "main"]);
      expect(calls.map((c) => c.name).sort()).toEqual(["biggest", "biggest", "main"]);
      for (const c of calls.filter((x) => x.name === "biggest")) expect(c.lines[0]).toBe(3);
    },
  },
  {
    id: "a constexpr function (C++) runs untraced; static_assert and an array bound still compile",
    name: "cx.cpp",
    src: `#include <cstdio>
constexpr int square(int n) {
    if (n < 0) {
        return -n * n;
    }
    return n * n;
}
static_assert(square(3) == 9, "compile-time call");
int arr[square(2)];
int main() {
    std::printf("%d %d\\n", square(5), (int)sizeof arr);
    return 0;
}
`,
    check: (calls, trace) => {
      expect(trace.codes).toContainEqual({ name: "square", line: 2, untraced: true });
      expect(calls.map((c) => c.name)).toEqual(["main"]);
      expect(calls[0].lines).toEqual([11, 12, -1]);
    },
  },
  {
    id: "if constexpr and declaration conditions (C++17): one event before the construct",
    name: "decl.cpp",
    src: `#include <cstdio>
int get(int v) { return v; }
template <int N> int pick() {
    if constexpr (N > 1) {
        return 2;
    }
    return 1;
}
int main() {
    if (int x = get(3)) {
        std::printf("%d\\n", x + pick<2>());
    }
    int k = 2;
    while (int y = get(k--)) {
        std::printf("%d\\n", y);
    }
    return 0;
}
`,
    main: [10, 11, 13, 14, 15, 15, 17, -1],
  },
  {
    id: "range-for (C++): one event per test, over a vector, a temporary and an array",
    name: "range.cpp",
    src: `#include <cstdio>
#include <vector>
std::vector<int> make() { return {4, 5}; }
int main() {
    std::vector<int> v = {1, 2, 3};
    int sum = 0;
    for (int x : v) {
        sum += x;
    }
    for (int x : make()) sum += x;
    int arr[2] = {10, 20};
    for (int &a : arr) a++;
    std::printf("%d %d\\n", sum, arr[0] + arr[1]);
    return 0;
}
`,
    check: (calls) => {
      const main = calls.find((c) => c.name === "main")!;
      const make = calls.find((c) => c.name === "make")!;
      expect(main.lines).toEqual([5, 6, 7, 8, 7, 8, 7, 8, 7, 10, 10, 10, 11, 12, 12, 12, 13, 14, -1]);
      expect(make.lines).toEqual([3, -1]);
    },
  },
  {
    id: "an exception leaving a call (C++) ends that call with -2",
    name: "ex.cpp",
    src: `#include <cstdio>
#include <stdexcept>
int risky(int v) {
    if (v > 1) {
        throw std::runtime_error("big");
    }
    return v;
}
int main() {
    try {
        risky(5);
    } catch (const std::exception &e) {
        std::printf("caught %s\\n", e.what());
    }
    return 0;
}
`,
    check: (calls) => {
      expect(calls.map((c) => c.name)).toEqual(["main", "risky"]);
      expect(calls[1].lines).toEqual([4, 5, -2]);
      expect(calls[0].lines.at(-1)).toBe(-1);
    },
  },
];

describe("run with steps: hard cases", () => {
  for (const h of HARD) {
    withCompiler(h.id, async () => {
      const { trace } = await both([[h.name, h.src]], h.stdin ?? "", h.std ? { ...DEFAULT_BUILD, cStd: h.std, warnings: ["-Wall"] } : undefined);
      const calls = linesByCall(trace);
      if (h.main) expect(calls.find((c) => c.name === "main")?.lines).toEqual(h.main);
      h.check?.(calls, trace);
    }, 120_000);
  }

  withCompiler("a program in several files: the run file is traced, the others run plain and untraced", async () => {
    const files: [string, string][] = [
      ["main.c", `#include <stdio.h>\n#include "util.h"\nint main(void) {\n    int n = twice(4);\n    printf("%d %d\\n", n, half(n));\n    return 0;\n}\n`],
      ["util.h", "int twice(int v);\nstatic int half(int v) {\n    if (v > 0) {\n        return v / 2;\n    }\n    return 0;\n}\n"],
      ["util.c", `#include "util.h"\nint twice(int v) {\n    if (v > 0) {\n        return 2 * v;\n    }\n    return 0;\n}\n`],
    ];
    const { trace, p } = await both(files);
    expect(p.stdout).toBe("8 4\n");
    expect(trace.codes).toEqual([{ name: "main", line: 3 }]);
    expect(linesByCall(trace)).toEqual([{ name: "main", lines: [4, 5, 6, -1] }]);
  }, 120_000);

  withCompiler("a crash: the run stops the same way, and the trace ends at the line that crashed", async () => {
    const p = PROGRAMS.find((x) => x.id === "c-crash")!;
    const { t, trace } = await both([[p.name, p.text]], p.stdin);
    expect(t.crash).toBeTruthy();
    const lines = linesByCall(trace)[0].lines;
    expect(lines.at(-1)).toBe(8);
  }, 120_000);

  withCompiler(`a long loop: the trace stops at ${TRACE_STEPS.toLocaleString("en-US")} line events, marked partial, and the program runs on to its end`, async () => {
    const src = C(`int main(void) {
    long sum = 0;
    for (int i = 0; i < 40000; i++) {
        sum += i % 7;
    }
    printf("%ld\\n", sum);
    return 0;
}
`);
    const { trace, p } = await both([["long.c", src]]);
    // 5,714 rounds of 0..6 (21 each), then 0 and 1.
    expect(p.stdout).toBe("119995\n");
    expect(trace.partial).toBe(true);
    const lineEvents = Array.from(trace.events).filter((v, i) => i % 2 === 1 && v > 0).length;
    expect(lineEvents).toBe(TRACE_STEPS);
  }, 120_000);

  withCompiler("security: a program that calls the trace imports itself with garbage finishes, and the trace holds only numbers in range", async () => {
    const src = `#include <stdio.h>
__attribute__((import_module("execflow"), import_name("line"))) int L(int);
__attribute__((import_module("execflow"), import_name("enter"))) int E(int);
__attribute__((import_module("execflow"), import_name("leave"))) void X(int);
int main(void) {
    int i;
    L(5); E(-1); E(999); E(1 << 30); X(7); X(-1);
    for (i = 0; i < 1000; i++) X(-1);
    E(0);
    L(-5); L(0); L(2000000000); L(20);
    for (i = 0; i < 1000000; i++) E(0);
    for (i = 0; i < 200000; i++) L(3);
    for (i = 0; i < 1000000; i++) X(-2);
    E(1);
    printf("survived\\n");
    return 0;
}
`;
    const b = await build({ files: [["evil.c", src]] });
    expect(b.ok, b.text).toBe(true);
    const codes = [{ name: "main", line: 5 }, { name: "other", line: 1, untraced: true as const }];
    const r = runWasm(b.wasm!, "", { codes, lines: 20 });
    expect(r.stdout).toBe("survived\n");
    expect(r.crash).toBeUndefined();
    const tr = r.trace!;
    expect(tr).toBeDefined();
    expect(checkTrace({ codes: tr.codes, calls: tr.calls, events: tr.events, partial: tr.partial })).toBeDefined();
    expect(Array.from(tr.calls).every((k) => k === 0)).toBe(true);
    expect(tr.calls.length).toBeLessThanOrEqual(MAX_TRACE_CALLS);
    for (let i = 0; i < tr.events.length; i += 2) {
      expect(tr.events[i] >= 0 && tr.events[i] < tr.calls.length).toBe(true);
      const v = tr.events[i + 1];
      expect(v === -1 || v === -2 || (v >= 1 && v <= 20)).toBe(true);
    }
    expect(Array.from(tr.events).filter((v, i) => i % 2 === 1 && v > 0).length).toBeLessThanOrEqual(TRACE_STEPS);
    expect(r.refused).toBeGreaterThan(200_000);
  }, 300_000);
});
