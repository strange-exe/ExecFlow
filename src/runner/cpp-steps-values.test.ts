/// <reference types="node" />
// Variable values for a C/C++ run with steps (stage 1 of the design study's approach A2): the
// rewrite's registrations, the host's records and the page's reading of them (cpp-steps-values.ts),
// compiled by the app's own vendored clang in Node (__fixtures__/clang-node.ts).
//   - Values off: the rewrite, the prelude and the compiled program's imports are what "Run with
//     steps" had before values existed.
//   - The texts, and the page's check of the rewrite's table.
//   - Compiled and run: every stage-1 kind, shadowing, a block's end, recursion, parameters, a
//     variable declared without a value, the kinds stage 1 skips, the caps.
//   - The oracle: programs print "@<line> name=value" at chosen points, and the values recorded at
//     the event on that line equal what the program printed (12 C and 6 C++ programs, from the
//     design spike).
//   - Security: a program that calls the decl import itself with wild numbers, a flood of calls, and
//     a values buffer tampered with after the run.
// The compiler tests are skipped locally when the pack or the grammars are missing, as in
// cpp-steps.test.ts, and fail in CI.
import { describe, expect, it } from "vitest";
import { EXAMPLES as PAGE_EXAMPLES } from "../pages/examples";
import { EXAMPLES as UI_EXAMPLES } from "../ui/examples";
import { withPack } from "../flowchart/fixtures/harness";
import type { RunTrace } from "../core/types";
import { build, example, exampleStdin, rewrite, runWasm, withClang } from "./__fixtures__/clang-node";
import { STEPS_PRELUDE, stepsPrelude, type StepsUnit } from "./cpp-steps-rewrite";
import { readStepsTrace, STEPS_BYTES } from "./cpp-steps-trace";
import { checkValuesMap, KIND, MAX_SLOTS, NOT_SET, readValues, VALUES_BYTES, VALUES_HEAD, valueText, type StepsValues } from "./cpp-steps-values";
import { VALUE_STEPS, VALUE_TEXT } from "./run-trace";

const withGrammars = withPack ? it : it.skip;
const withCompiler = withClang ? it : it.skip;

// ---------------------------------------------------------------- helpers

/** Each kept event's values (its call's names and texts then), for the first VALUE_STEPS events. */
function valuesByEvent(trace: RunTrace): Map<string, string>[] {
  const v = trace.values!;
  const state = new Map<number, Map<string, string>>();
  const out: Map<string, string>[] = [];
  let d = 0;
  for (let i = 0; 2 * i < trace.events.length; i++) {
    const call = trace.events[2 * i];
    let s = state.get(call);
    if (!s) state.set(call, (s = new Map()));
    for (; d + 2 < v.deltas.length && v.deltas[d] === i; d += 3) {
      const name = v.names[v.deltas[d + 1]];
      if (v.deltas[d + 2] < 0) s.delete(name);
      else s.set(name, v.texts[v.deltas[d + 2]]);
    }
    out.push(new Map(s));
  }
  return out;
}

/** The values at the k-th event on `line` (0-based, in run order). */
function at(trace: RunTrace, line: number, k = 0): Map<string, string> {
  const all = valuesByEvent(trace);
  let seen = 0;
  for (let i = 0; 2 * i < trace.events.length; i++) {
    if (trace.events[2 * i + 1] !== line) continue;
    if (seen++ === k) return all[i];
  }
  throw new Error(`no event #${k + 1} on line ${line}`);
}

/** A program built plain and with steps and values; both must build and print the same. */
async function withValues(name: string, src: string, stdin = "") {
  const plain = await build({ files: [[name, src]] });
  expect(plain.ok, plain.text).toBe(true);
  const built = await build({ files: [[name, src]], steps: true, values: true });
  expect(built.ok, built.text).toBe(true);
  const p = runWasm(plain.wasm!, stdin);
  const r = runWasm(built.wasm!, stdin, built.steps);
  expect(r.stdout).toBe(p.stdout);
  expect(r.exit).toBe(p.exit);
  expect(r.crash).toBe(p.crash);
  expect(r.trace?.values, "the trace has values").toBeDefined();
  return { r, trace: r.trace!, unit: built.steps!, built };
}

const importsOf = (wasm: Uint8Array) => WebAssembly.Module.imports(new WebAssembly.Module(wasm as Uint8Array<ArrayBuffer>)).filter((i) => i.module === "execflow").map((i) => i.name).sort();
const ascii = (t: string) => [...t].every((ch) => { const c = ch.codePointAt(0)!; return (c >= 32 && c < 127) || c === 0x2026; });

// ---------------------------------------------------------------- the programs (oracle)

interface Prog {
  id: string;
  name: string;
  src: string;
  stdin?: string;
  /** Names the program prints that stage 1 doesn't show (a reference, a C++ enum): never recorded. */
  skip?: string[];
}

const PR = (fmt: string, args: string) => `    printf("@%d ${fmt}\\n", __LINE__${args ? ", " + args : ""});`;
const PC = (items: string) => `    std::cout << "@" << __LINE__ << ${items} << "\\n";`;

const C_PROGRAMS: Prog[] = [
  { id: "c01-ints-loop", name: "c01.c", src: `#include <stdio.h>
int main(void) {
    int n = 5;
    int sum = 0;
    int i;
${PR("n=%d sum=%d", "n, sum")}
    for (i = 1; i <= n; i++) {
        sum += i;
${PR("n=%d sum=%d i=%d", "n, sum, i")}
    }
${PR("n=%d sum=%d i=%d", "n, sum, i")}
    return 0;
}
` },
  { id: "c02-chars", name: "c02.c", stdin: "q\n", src: `#include <stdio.h>
int main(void) {
    char c = 'a';
    unsigned char uc = 200;
    signed char sc = -5;
    char d;
    scanf(" %c", &d);
${PR("c=%d uc=%d sc=%d d=%d", "c, uc, sc, d")}
    c = c + 1;
    uc = uc + 100;
    sc--;
    d = d - 32;
${PR("c=%d uc=%d sc=%d d=%d", "c, uc, sc, d")}
    printf("%c%c\\n", c, d);
    return 0;
}
` },
  { id: "c03-floats", name: "c03.c", src: `#include <stdio.h>
int main(void) {
    float f = 0.1f;
    double d = 1.0 / 3.0;
    double big = 1e300;
    float tiny = 1e-30f;
${PR("f=%.17g d=%.17g big=%.17g tiny=%.17g", "(double)f, d, big, (double)tiny")}
    f = f * 3;
    d = d * d;
    big = big * 10;
    tiny = tiny / 3;
${PR("f=%.17g d=%.17g big=%.17g tiny=%.17g", "(double)f, d, big, (double)tiny")}
    double huge = big * 1e300;
    double neg = -huge;
${PR("huge=%.17g neg=%.17g", "huge, neg")}
    return 0;
}
` },
  { id: "c04-bool", name: "c04.c", src: `#include <stdio.h>
#include <stdbool.h>
int main(void) {
    bool b = true;
    _Bool c = 0;
    int i;
    for (i = 0; i < 3; i++) {
        b = !b;
        c = (i == 1);
${PR("b=%d c=%d i=%d", "b, c, i")}
    }
    return 0;
}
` },
  { id: "c05-shadow", name: "c05.c", src: `#include <stdio.h>
int main(void) {
    int x = 1;
    int y = 10;
${PR("x=%d y=%d", "x, y")}
    {
        int x = 2;
${PR("x=%d y=%d", "x, y")}
        {
            int x = 3;
            int y = 30;
${PR("x=%d y=%d", "x, y")}
            x++;
${PR("x=%d y=%d", "x, y")}
        }
${PR("x=%d y=%d", "x, y")}
    }
    for (int x = 7; x < 9; x++) {
        int y = x * 2;
${PR("x=%d y=%d", "x, y")}
    }
${PR("x=%d y=%d", "x, y")}
    return 0;
}
` },
  { id: "c06-recursion", name: "c06.c", src: `#include <stdio.h>
int fact(int n) {
${PR("n=%d", "n")}
    if (n <= 1) {
        return 1;
    }
    int r = fact(n - 1);
${PR("n=%d r=%d", "n, r")}
    return n * r;
}
int gcd(int a, int b) {
${PR("a=%d b=%d", "a, b")}
    if (b == 0) {
        return a;
    }
    return gcd(b, a % b);
}
int main(void) {
    int result = fact(5);
${PR("result=%d", "result")}
    int g = gcd(48, 18);
${PR("result=%d g=%d", "result, g")}
    return 0;
}
` },
  { id: "c07-uninit-benign", name: "c07.c", src: `#include <stdio.h>
int main(void) {
    int u;
    int v = 3;
${PR("v=%d", "v")}
    u = 7;
${PR("u=%d v=%d", "u, v")}
    return 0;
}
` },
  { id: "c08-address-taken", name: "c08.c", stdin: "42\n", src: `#include <stdio.h>
void swap(int *a, int *b) {
    int t = *a;
    *a = *b;
    *b = t;
}
int main(void) {
    int n;
    int x = 1, y = 2;
    scanf("%d", &n);
${PR("n=%d x=%d y=%d", "n, x, y")}
    int *p = &x;
    *p = 9;
${PR("n=%d x=%d y=%d", "n, x, y")}
    swap(&x, &y);
${PR("n=%d x=%d y=%d", "n, x, y")}
    return 0;
}
` },
  { id: "c09-loops-break-continue", name: "c09.c", src: `#include <stdio.h>
int main(void) {
    int i = 0;
    int total = 0;
    while (i < 6) {
        i++;
        if (i == 2) continue;
        if (i == 5) break;
        total += i;
${PR("i=%d total=%d", "i, total")}
    }
    int j = 3;
    do {
        j--;
${PR("j=%d", "j")}
    } while (j > 0);
    for (int a = 0; a < 2; a++) {
        for (int b = 0; b < 2; b++) {
            int prod = a * b;
${PR("a=%d b=%d prod=%d", "a, b, prod")}
        }
    }
${PR("i=%d j=%d total=%d", "i, j, total")}
    return 0;
}
` },
  { id: "c10-int-types", name: "c10.c", src: `#include <stdio.h>
#include <stdint.h>
#include <stddef.h>
int main(void) {
    short s = -300;
    unsigned short us = 65535;
    long l = -100000L;
    unsigned long ul = 4000000000UL;
    long long ll = -9000000000000000000LL;
    unsigned long long ull = 18000000000000000000ULL;
    size_t sz = 12345;
    uint8_t u8 = 250;
    int64_t i64 = 1234567890123LL;
    unsigned int ui = 4294967295u;
${PR("s=%d us=%d l=%ld ul=%lu ll=%lld ull=%llu sz=%zu u8=%d i64=%lld ui=%u", "s, us, l, ul, ll, ull, sz, u8, i64, ui")}
    s++;
    us++;
    ll--;
    u8 += 10;
    ui++;
    ull++;
${PR("s=%d us=%d l=%ld ul=%lu ll=%lld ull=%llu sz=%zu u8=%d i64=%lld ui=%u", "s, us, l, ul, ll, ull, sz, u8, i64, ui")}
    return 0;
}
` },
  { id: "c11-enum-const-volatile", name: "c11.c", src: `#include <stdio.h>
enum Color { RED, GREEN = 5, BLUE };
int main(void) {
    enum Color c = GREEN;
    const int k = 42;
    volatile int v = 7;
    const volatile int cv = 8;
${PR("c=%d k=%d v=%d cv=%d", "(int)c, k, v, cv")}
    c = BLUE;
    v += 1;
${PR("c=%d k=%d v=%d cv=%d", "(int)c, k, v, cv")}
    return 0;
}
` },
  { id: "c12-static-switch-goto", name: "c12.c", src: `#include <stdio.h>
int counter(void) {
    static int calls = 0;
    calls++;
${PR("calls=%d", "calls")}
    return calls;
}
int main(void) {
    int k = 0;
    int pick = 2;
    int r = counter() + counter();
    switch (pick) {
        case 1:
            k = 10;
            break;
        case 2: {
            int z = 5;
            k = z * 2;
${PR("z=%d k=%d", "z, k")}
            break;
        }
        default:
            k = -1;
    }
    int t = k > 5 ? 1 : 0;
retry:
    k--;
    if (k > 8) goto retry;
${PR("k=%d t=%d r=%d", "k, t, r")}
    return 0;
}
` },
];

const CPP_PROGRAMS: Prog[] = [
  { id: "p01-references", name: "p01.cpp", skip: ["x", "v", "ref"], src: `#include <iostream>
#include <iomanip>
void inc(int &x) {
    x++;
${PC('" x=" << x')}
}
double half(const double &v) {
    double r = v / 2;
${PC('" v=" << v << " r=" << r')}
    return r;
}
int main() {
    std::cout << std::setprecision(17);
    int n = 4;
    double d = 5.0;
    inc(n);
${PC('" n=" << n << " d=" << d')}
    int &ref = n;
    ref = 20;
${PC('" n=" << n << " ref=" << ref')}
    double h = half(d);
${PC('" h=" << h')}
    return 0;
}
` },
  { id: "p02-range-for", name: "p02.cpp", skip: ["x", "e"], src: `#include <iostream>
#include <vector>
int main() {
    int arr[4] = {3, 1, 4, 1};
    std::vector<int> v = {5, 9, 2};
    int sum = 0;
    for (int a : arr) {
        sum += a;
${PC('" a=" << a << " sum=" << sum')}
    }
    for (auto &x : v) {
        x *= 2;
        sum += x;
${PC('" x=" << x << " sum=" << sum')}
    }
    for (const auto &e : v) {
${PC('" e=" << e << " sum=" << sum')}
    }
    return 0;
}
` },
  { id: "p03-recursion-cin", name: "p03.cpp", stdin: "48 18\n", src: `#include <iostream>
int gcd(int a, int b) {
${PC('" a=" << a << " b=" << b')}
    if (b == 0) {
        return a;
    }
    return gcd(b, a % b);
}
int fib(int n) {
${PC('" n=" << n')}
    if (n < 2) {
        return n;
    }
    int x = fib(n - 1);
    int y = fib(n - 2);
${PC('" n=" << n << " x=" << x << " y=" << y')}
    return x + y;
}
int main() {
    int a, b;
    std::cin >> a >> b;
${PC('" a=" << a << " b=" << b')}
    int g = gcd(a, b);
    int f = fib(5);
${PC('" g=" << g << " f=" << f')}
    return 0;
}
` },
  { id: "p04-shadow-scopes", name: "p04.cpp", src: `#include <iostream>
int main() {
    int x = 1;
    {
        int x = 2;
${PC('" x=" << x')}
        for (int x = 3; x < 5; x++) {
            int y = x * 10;
${PC('" x=" << x << " y=" << y')}
        }
${PC('" x=" << x')}
    }
    if (int w = x + 4) {
${PC('" x=" << x')}
    }
${PC('" x=" << x')}
    return 0;
}
` },
  { id: "p05-types-auto-enum", name: "p05.cpp", skip: ["m"], src: `#include <iostream>
#include <iomanip>
#include <cstdint>
#include <cstddef>
enum class Mode : unsigned char { Off, On = 200 };
int main() {
    std::cout << std::setprecision(17);
    auto a = 7;
    auto b = 2.5;
    auto c = 'z';
    size_t n = 99;
    std::uint8_t u = 255;
    Mode m = Mode::On;
    constexpr int K = 12;
    const bool flag = true;
    float f = 1.25f;
${PC('" a=" << a << " b=" << b << " c=" << (int)c << " n=" << n << " u=" << (int)u << " m=" << (int)m << " K=" << K << " flag=" << (int)flag << " f=" << f')}
    a += K;
    b *= 2;
    c++;
    n--;
    u++;
    f /= 2;
${PC('" a=" << a << " b=" << b << " c=" << (int)c << " n=" << n << " u=" << (int)u << " f=" << f')}
    return 0;
}
` },
  { id: "p06-string-vector-while-cin", name: "p06.cpp", stdin: "4 8 15 16\n", src: `#include <iostream>
#include <iomanip>
#include <string>
#include <vector>
int main() {
    std::cout << std::setprecision(17);
    std::string name = "list";
    std::vector<int> nums;
    int x;
    int count = 0;
    long total = 0;
    while (std::cin >> x) {
        nums.push_back(x);
        count++;
        total += x;
${PC('" x=" << x << " count=" << count << " total=" << total')}
    }
    double avg = count ? (double)total / count : 0.0;
${PC('" count=" << count << " total=" << total << " avg=" << avg')}
    return 0;
}
` },
];

/** A recorded text as a number, to compare with what printf or cout printed (%d of a char, 0/1 of a bool). */
function numberOf(text: string): number | bigint | null {
  if (text.endsWith(NOT_SET)) return null; // a value the program printed is set
  if (text === "true") return 1;
  if (text === "false") return 0;
  const ch = /^'(.*)'$/.exec(text);
  if (ch) {
    const named: Record<string, number> = { "\\0": 0, "\\a": 7, "\\b": 8, "\\t": 9, "\\n": 10, "\\v": 11, "\\f": 12, "\\r": 13, "\\'": 39, "\\\\": 92 };
    const t = ch[1];
    const code = named[t] ?? (t.startsWith("\\x") ? parseInt(t.slice(2), 16) : t.length === 1 ? t.charCodeAt(0) : NaN);
    // A plain char is signed here (wasm32): 200 prints as -56 with %d.
    return code >= 128 ? code - 256 : code;
  }
  if (/^-?\d+$/.test(text)) return BigInt(text);
  if (text === "inf") return Infinity;
  if (text === "-inf") return -Infinity;
  return Number(text);
}

function samePrinted(printed: string, recorded: string): boolean {
  const r = numberOf(recorded);
  if (r === null) return false;
  if (typeof r === "bigint") return /^-?\d+$/.test(printed) && BigInt(printed) === r;
  const p = printed === "inf" ? Infinity : printed === "-inf" ? -Infinity : Number(printed);
  // A float's text is its shortest form; what was printed is the exact double of the same float.
  return p === r || Math.fround(p) === Math.fround(r) && Math.fround(p) === p;
}

/** Compares every probe line the program printed with the values recorded at the event on that line. */
function oracle(p: Prog, stdout: string, trace: RunTrace): { values: number; failures: string[] } {
  const failures: string[] = [];
  const seen = new Map<number, number>();
  let values = 0;
  for (const row of stdout.split("\n")) {
    const m = /^@(\d+)((?: [A-Za-z_]\w*=\S+)*)\s*$/.exec(row);
    if (!m) continue;
    const line = Number(m[1]);
    const k = seen.get(line) ?? 0;
    seen.set(line, k + 1);
    const vals = at(trace, line, k);
    for (const [, name, printed] of m[2].matchAll(/ ([A-Za-z_]\w*)=(\S+)/g)) {
      values++;
      const rec = vals.get(name);
      if (p.skip?.includes(name)) {
        if (rec !== undefined) failures.push(`${p.id} line ${line} #${k + 1}: ${name} is a kind stage 1 skips, recorded ${rec}`);
        continue;
      }
      if (rec === undefined) failures.push(`${p.id} line ${line} #${k + 1}: ${name} printed ${printed}, nothing recorded`);
      else if (!samePrinted(printed, rec)) failures.push(`${p.id} line ${line} #${k + 1}: ${name} printed ${printed}, recorded ${rec}`);
    }
  }
  return { values, failures };
}

// ---------------------------------------------------------------- values off

const EXAMPLE_PROGRAMS = [
  ...Object.entries(PAGE_EXAMPLES)
    .filter(([, e]) => /\.(c|cpp)$/.test(e.name))
    .map(([id, e]) => ({ id, name: e.name, text: example(id + (e.name.endsWith(".cpp") ? ".cpp" : ".c")), stdin: exampleStdin(id) })),
  ...UI_EXAMPLES.filter((e) => /\.(c|cpp)$/.test(e.name)).map((e) => ({ id: `new:${e.name}`, name: e.name, text: e.code, stdin: e.input.join("\n") })),
];

describe("values off: a run with steps is what it was", () => {
  it("the prelude without values is the steps prelude, with no decl import", () => {
    expect(stepsPrelude(false)).toBe(STEPS_PRELUDE);
    expect(STEPS_PRELUDE).not.toContain('import_name("decl")');
    expect(STEPS_PRELUDE).not.toContain("__ce_d");
    expect(stepsPrelude(true).startsWith(STEPS_PRELUDE)).toBe(true);
    expect(stepsPrelude(true)).toContain('import_name("decl")');
  });

  withGrammars("the rewrite without values has no registrations and no table, for every example", async () => {
    for (const p of EXAMPLE_PROGRAMS) {
      const off = await rewrite(p.name, p.text);
      const on = await rewrite(p.name, p.text, true);
      expect("values" in off, p.id).toBe(false);
      expect(off.text, p.id).not.toContain("__ce_d(");
      // Values add registrations only: the codes, the skipped list and the events are the same.
      expect(on.codes, p.id).toEqual(off.codes);
      expect(on.skipped, p.id).toEqual(off.skipped);
      expect(on.values, p.id).toBeDefined();
      expect(on.text.split("\n").length, p.id).toBe(p.text.split("\n").length);
      const events = (u: StepsUnit) => u.text.match(/__ce_(l|e|x)\w*\(/g)?.length ?? 0;
      expect(events(on), p.id).toBe(events(off));
    }
  });

  withCompiler("a build with steps only imports line, enter and leave; with values, decl too", async () => {
    const src = "#include <stdio.h>\nint main(void) {\n    int a = 1;\n    printf(\"%d\\n\", a);\n    return 0;\n}\n";
    const off = await build({ files: [["a.c", src]], steps: true });
    const on = await build({ files: [["a.c", src]], steps: true, values: true });
    expect(importsOf(off.wasm!)).toEqual(["enter", "leave", "line"]);
    expect(importsOf(on.wasm!)).toEqual(["decl", "enter", "leave", "line"]);
    // A run with steps only has no values, even with a table at hand.
    const r = runWasm(off.wasm!, "", off.steps);
    expect(r.trace!.values).toBeUndefined();
  }, 120_000);
});

// ---------------------------------------------------------------- texts and the table check

describe("values: the texts", () => {
  it("integers of every size, signed and unsigned", () => {
    expect(valueText(KIND.signed, 4, -5, 0)).toBe("-5");
    expect(valueText(KIND.unsigned, 4, -1, 0)).toBe("4294967295");
    expect(valueText(KIND.signed, 2, 0xfed4, 0)).toBe("-300");
    expect(valueText(KIND.unsigned, 2, 0xffff, 0)).toBe("65535");
    expect(valueText(KIND.signed, 1, 0xfb, 0)).toBe("-5");
    expect(valueText(KIND.unsigned, 1, 200, 0)).toBe("200");
    expect(valueText(KIND.signed, 8, 0, -0x80000000)).toBe("-9223372036854775808");
    expect(valueText(KIND.unsigned, 8, -1, -1)).toBe("18446744073709551615");
    expect(valueText(KIND.signed, 8, 0x71fb04cb, 0x11f)).toBe("1234567890123");
  });

  it("a char as C writes it, control characters escaped: every text is printable ASCII", () => {
    expect(valueText(KIND.char, 1, 65, 0)).toBe("'A'");
    expect(valueText(KIND.char, 1, 10, 0)).toBe("'\\n'");
    expect(valueText(KIND.char, 1, 0, 0)).toBe("'\\0'");
    expect(valueText(KIND.char, 1, 7, 0)).toBe("'\\a'");
    expect(valueText(KIND.char, 1, 27, 0)).toBe("'\\x1b'");
    expect(valueText(KIND.char, 1, 0xc8, 0)).toBe("'\\xc8'");
    expect(valueText(KIND.char, 1, 39, 0)).toBe("'\\''");
    for (let b = 0; b < 256; b++) expect(ascii(valueText(KIND.char, 1, b, 0)), String(b)).toBe(true);
  });

  it("a bool is true or false, and any other byte says so", () => {
    expect(valueText(KIND.bool, 1, 1, 0)).toBe("true");
    expect(valueText(KIND.bool, 1, 0, 0)).toBe("false");
    expect(valueText(KIND.bool, 1, 7, 0)).toBe("7 (not a bool)");
  });

  it("float and double the way Python writes them", () => {
    const f32 = (x: number) => new Int32Array(new Float32Array([x]).buffer)[0];
    const f64 = (x: number) => Array.from(new Int32Array(new Float64Array([x]).buffer));
    const d = (x: number) => valueText(KIND.double, 8, f64(x)[0], f64(x)[1]);
    expect(valueText(KIND.float, 4, f32(0.1), 0)).toBe("0.1");
    expect(valueText(KIND.float, 4, f32(0.3), 0)).toBe("0.3");
    expect(valueText(KIND.float, 4, f32(1.25), 0)).toBe("1.25");
    expect(d(1 / 3)).toBe("0.3333333333333333");
    expect(d(2)).toBe("2.0");
    expect(d(1e300)).toBe("1e+300");
    expect(d(1e16)).toBe("1e+16");
    expect(d(2.5e-5)).toBe("2.5e-05");
    expect(d(-0)).toBe("-0.0");
    expect(d(Infinity)).toBe("inf");
    expect(d(-Infinity)).toBe("-inf");
    expect(d(NaN)).toBe("nan");
  });

  it("a value not set yet says so, and no text is longer than Python's", () => {
    expect(valueText(KIND.signed, 4, 0, 0, true)).toBe(`0${NOT_SET}`);
    // The longest texts there are: still whole, within VALUE_TEXT.
    const f64 = Array.from(new Int32Array(new Float64Array([-2.2250738585072014e-308]).buffer));
    for (const t of [valueText(KIND.signed, 8, 0, -0x80000000, true), valueText(KIND.double, 8, f64[0], f64[1], true), valueText(KIND.bool, 1, 255, 0, true)]) {
      expect([...t].length, t).toBeLessThanOrEqual(VALUE_TEXT);
      expect(t.endsWith(NOT_SET), t).toBe(true);
    }
  });
});

describe("values: the page checks the rewrite's table", () => {
  const good = (): StepsValues => ({ vars: [[{ name: "a", flags: 0 }, { name: "b", flags: 1 }]], rows: [[2, 1, 0, 0, 3, 3, 2, 0]] });

  it("a good table passes, as a copy", () => {
    const g = good();
    const c = checkValuesMap(g, 1, 5)!;
    expect(c).toEqual(g);
    expect(c.vars).not.toBe(g.vars);
  });

  it.each([
    ["a name that isn't an identifier", (m: StepsValues) => (m.vars[0][0].name = "<img src=x>")],
    ["a name with a control character", (m: StepsValues) => (m.vars[0][0].name = "a" + String.fromCodePoint(7))],
    ["an empty name", (m: StepsValues) => (m.vars[0][0].name = "")],
    ["unknown flags", (m: StepsValues) => (m.vars[0][0].flags = 4)],
    ["too many variables", (m: StepsValues) => (m.vars[0] = Array.from({ length: MAX_SLOTS + 1 }, (_, i) => ({ name: `v${i}`, flags: 0 })))],
    ["a mask naming a slot that doesn't exist", (m: StepsValues) => (m.rows[0][1] = 4)],
    ["a negative mask", (m: StepsValues) => (m.rows[0][2] = -1)],
    ["rows out of line order", (m: StepsValues) => (m.rows[0][4] = 2)],
    ["a line past the file", (m: StepsValues) => (m.rows[0][4] = 6)],
    ["a line 0", (m: StepsValues) => (m.rows[0][0] = 0)],
    ["a row cut short", (m: StepsValues) => m.rows[0].pop()],
    ["a fractional number", (m: StepsValues) => (m.rows[0][1] = 0.5)],
    ["a table for another number of codes", (m: StepsValues) => m.vars.push([])],
  ])("refuses %s", (_, spoil) => {
    const m = good();
    spoil(m);
    expect(checkValuesMap(m, 1, 5)).toBeNull();
  });

  it("refuses what isn't a table", () => {
    for (const raw of [null, undefined, 7, "x", {}, { vars: [], rows: {} }, { vars: [[{}]], rows: [[]] }]) expect(checkValuesMap(raw, 1, 5)).toBeNull();
  });
});

// ---------------------------------------------------------------- compiled and run

const C = (body: string) => `#include <stdio.h>\n${body}`;

describe("values: compiled and run", () => {
  withCompiler("every stage-1 kind in C, enums as their number", async () => {
    const src = C(`#include <stdbool.h>
enum E { A, B = 7 };
int main(void) {
    int i = -5;
    unsigned u = 4000000000u;
    short s = -2;
    unsigned short us = 65535;
    long l = -100000L;
    long long ll = -9000000000000000000LL;
    unsigned long long ull = 18000000000000000000ULL;
    char c = '\\n';
    signed char sc = -1;
    unsigned char uc = 255;
    bool b = 1;
    float f = 0.1f;
    double d = 1.0 / 3;
    enum E e = B;
    printf("%d\\n", i);
    return 0;
}
`);
    const { trace } = await withValues("k.c", src);
    expect(Object.fromEntries(at(trace, 19))).toEqual({
      i: "-5", u: "4000000000", s: "-2", us: "65535", l: "-100000", ll: "-9000000000000000000", ull: "18000000000000000000",
      c: "'\\n'", sc: "-1", uc: "255", b: "true", f: "0.1", d: "0.3333333333333333", e: "7",
    });
  }, 120_000);

  withCompiler("every stage-1 kind in C++, auto and typedefs by what the compiler says", async () => {
    const src = `#include <cstdio>
#include <cstdint>
#include <cstddef>
typedef unsigned short word;
int main() {
    auto a = 7;
    auto big = 9000000000LL;
    bool yes = true;
    char c = 'q';
    word w = 513;
    std::int8_t i8 = -3;
    std::uint64_t u64 = 18000000000000000000ULL;
    size_t n = 99;
    double half = 0.5;
    float f = 1.25f;
    std::printf("%d\\n", a);
    return 0;
}
`;
    const { trace } = await withValues("k.cpp", src);
    expect(Object.fromEntries(at(trace, 17))).toEqual({
      a: "7", big: "9000000000", yes: "true", c: "'q'", w: "513", i8: "-3", u64: "18000000000000000000", n: "99", half: "0.5", f: "1.25",
    });
  }, 120_000);

  withCompiler("the kinds stage 1 skips are never shown: arrays, pointers, references, structs, strings, register, long double", async () => {
    const src = `#include <cstdio>
#include <string>
#include <vector>
struct P { int x; int y; };
enum class Mode { Off, On };
int main() {
    int arr[3] = {1, 2, 3};
    int n = 4;
    int *p = &n;
    int &r = n;
    P pt = {1, 2};
    std::string s = "hi";
    std::vector<int> v = {1};
    long double ld = 1.5L;
    const char *msg = "x";
    Mode m = Mode::On;
    std::printf("%d %d %d %d %s %zu %g %s %d\\n", arr[0], *p, r, pt.x, s.c_str(), v.size(), (double)ld, msg, (int)m);
    return 0;
}
`;
    const { trace, r: ran } = await withValues("skip.cpp", src);
    expect(ran.stdout).toBe("1 4 4 1 hi 1 1.5 x 1\n");
    expect(trace.values!.names).toEqual(["n"]);
    expect(Object.fromEntries(at(trace, 18))).toEqual({ n: "4" });
    // C: register (no address to read), an array of char, a pointer, a struct.
    const c = C(`struct P { int x; };
int main(void) {
    register int fast = 3;
    char word[8] = "hi";
    int k = 2;
    int *q = &k;
    struct P pt = {1};
    printf("%d %s %d %d\\n", fast, word, *q, pt.x);
    return 0;
}
`);
    const r = await withValues("skip.c", c);
    expect(r.trace.values!.names).toEqual(["k"]);
    expect(Object.fromEntries(at(r.trace, 10))).toEqual({ k: "2" });
  }, 120_000);

  withCompiler("shadowing shows the inner variable; when its block ends the outer one is back and the inner-only name leaves", async () => {
    const p = C_PROGRAMS.find((x) => x.id === "c05-shadow")!;
    const { trace } = await withValues(p.name, p.src);
    expect(Object.fromEntries(at(trace, 8))).toEqual({ x: "2", y: "10" });
    expect(Object.fromEntries(at(trace, 12))).toEqual({ x: "3", y: "30" });
    expect(Object.fromEntries(at(trace, 16))).toEqual({ x: "2", y: "10" });
    expect(Object.fromEntries(at(trace, 20, 1))).toEqual({ x: "8", y: "16" });
    expect(Object.fromEntries(at(trace, 22))).toEqual({ x: "1", y: "10" });
  }, 120_000);

  withCompiler("a block's variable leaves the row when the block ends", async () => {
    const src = C(`int main(void) {
    int keep = 1;
    {
        int t = 5;
        t++;
        keep += t;
    }
    printf("%d\\n", keep);
    return 0;
}
`);
    const { trace } = await withValues("b.c", src);
    expect(Object.fromEntries(at(trace, 7))).toEqual({ keep: "1", t: "6" });
    expect(Object.fromEntries(at(trace, 9))).toEqual({ keep: "7" });
  }, 120_000);

  withCompiler("recursion and parameters: each call has its own values", async () => {
    const src = C(`int fact(int n, double scale) {
    if (n <= 1) {
        return 1;
    }
    int r = fact(n - 1, scale / 2);
    return n * r;
}
int main(void) {
    int x = fact(4, 8.0);
    printf("%d\\n", x);
    return 0;
}
`);
    const { trace } = await withValues("f.c", src);
    // The if line of fact, once per call: n 4, 3, 2, 1 and scale halving.
    for (const [k, n, scale] of [[0, "4", "8.0"], [1, "3", "4.0"], [2, "2", "2.0"], [3, "1", "1.0"]] as const) {
      expect(Object.fromEntries(at(trace, 3, k)), `call ${k + 1}`).toEqual({ n, scale });
    }
    // Back in each call after the deeper ones returned (n 2, 3, then 4): its own n, and r from them.
    expect(Object.fromEntries(at(trace, 7, 0))).toEqual({ n: "2", scale: "2.0", r: "1" });
    expect(Object.fromEntries(at(trace, 7, 2))).toEqual({ n: "4", scale: "8.0", r: "6" });
    expect(Object.fromEntries(at(trace, 11))).toEqual({ x: "24" });
  }, 120_000);

  withCompiler("a name longer than the page shows is left out, and the other variables keep their values", async () => {
    // Legal C, but longer than MAX_NAME: the page refuses a table holding it, which used to turn
    // values off for the whole file.
    const long = "v".repeat(301);
    const src = C(`int main(void) {
    int ${long} = 1;
    int x = 2;
    printf("%d %d\\n", ${long}, x);
    return 0;
}
`);
    const { trace, unit } = await withValues("long.c", src);
    expect(unit.values!.vars.flat().map((v) => v.name)).not.toContain(long);
    expect(Object.fromEntries(at(trace, 5))).toEqual({ x: "2" });
  }, 120_000);

  withCompiler("a variable declared without a value says \"not set yet\" until the code writes it (assignment, scanf, cin)", async () => {
    const c = C(`int main(void) {
    int u;
    int v = 3;
    int n;
    printf("%d\\n", v);
    u = 7;
    scanf("%d", &n);
    printf("%d %d %d\\n", u, v, n);
    return 0;
}
`);
    const { trace } = await withValues("u.c", c, "5\n");
    const before = at(trace, 6);
    expect(before.get("u")!.endsWith(NOT_SET)).toBe(true);
    expect(before.get("n")!.endsWith(NOT_SET)).toBe(true);
    expect(before.get("v")).toBe("3");
    // Line 7 is `u = 7;` itself: its event comes before it runs.
    expect(at(trace, 7).get("u")!.endsWith(NOT_SET)).toBe(true);
    expect(at(trace, 8).get("u")).toBe("7");
    expect(at(trace, 8).get("n")!.endsWith(NOT_SET)).toBe(true);
    expect(Object.fromEntries(at(trace, 9))).toEqual({ u: "7", v: "3", n: "5" });
    const cpp = `#include <iostream>
int main() {
    int a, b;
    std::cin >> a >> b;
    std::cout << a + b << "\\n";
    return 0;
}
`;
    const r = await withValues("u.cpp", cpp, "2 3\n");
    expect(at(r.trace, 4).get("a")!.endsWith(NOT_SET)).toBe(true);
    expect(Object.fromEntries(at(r.trace, 5))).toEqual({ a: "2", b: "3" });
  }, 120_000);

  withCompiler("a loop's variable declared again each round starts \"not set yet\" each round; a for loop's own variable doesn't", async () => {
    const src = C(`int main(void) {
    for (int i = 0; i < 2; i++) {
        int t;
        t = i * 10;
        printf("%d\\n", t);
    }
    return 0;
}
`);
    const { trace } = await withValues("l.c", src);
    for (const k of [0, 1]) {
      expect(at(trace, 5, k).get("t")!.endsWith(NOT_SET), `round ${k + 1}`).toBe(true);
      expect(at(trace, 6, k).get("t"), `round ${k + 1}`).toBe(String(k * 10));
      expect(at(trace, 6, k).get("i"), `round ${k + 1}`).toBe(String(k));
    }
    expect(at(trace, 3, 2).get("i")).toBe("2");
  }, 120_000);

  withCompiler(`a long loop: values for the first ${VALUE_STEPS.toLocaleString("en-US")} events, the rest marked unknown`, async () => {
    const src = C(`int main(void) {
    long sum = 0;
    for (int i = 0; i < 20000; i++) {
        sum += i;
    }
    printf("%ld\\n", sum);
    return 0;
}
`);
    const { trace } = await withValues("long.c", src);
    const v = trace.values!;
    expect(v.cut).toBe(VALUE_STEPS);
    for (let d = 0; d < v.deltas.length; d += 3) expect(v.deltas[d]).toBeLessThan(VALUE_STEPS);
    expect(at(trace, 5, 100).get("i")).toBe("100");
  }, 120_000);

  withCompiler("many changes per event: the records' pool runs out before the cap, and values stop there cleanly", async () => {
    const names = Array.from({ length: 30 }, (_, i) => `a${i}`);
    const src = C(`int main(void) {
    long long ${names.map((n) => `${n} = 0`).join(", ")};
    for (int i = 0; i < 6000; i++) {
        ${names.map((n) => `${n} += i`).join(", ")};
    }
    printf("%lld\\n", a0 + a29);
    return 0;
}
`);
    const { trace, r } = await withValues("pool.c", src);
    const v = trace.values!;
    expect(r.valuesHead![1]).toBeGreaterThan(0);
    expect(v.cut).not.toBeNull();
    expect(v.cut!).toBeLessThan(VALUE_STEPS);
    for (let d = 0; d < v.deltas.length; d += 3) expect(v.deltas[d]).toBeLessThan(v.cut!);
  }, 120_000);

  withCompiler("every C and C++ example that builds builds with values, and prints the same unless it has a mistake that reads memory nobody set", async () => {
    let built = 0;
    const differ: string[] = [];
    for (const p of EXAMPLE_PROGRAMS) {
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
    expect(built).toBeGreaterThan(25);
    // The one that differs is the guide's "forgot the &" mistake: scanf("%d", age) with age never
    // set, which is why the control says a program with a mistake may print something else.
    expect(differ).toEqual(["c-amp"]);
  }, 900_000);
});

describe("values: the oracle (recorded values equal what the program prints at the same points)", () => {
  for (const [lang, list] of [["C", C_PROGRAMS], ["C++", CPP_PROGRAMS]] as const) {
    withCompiler(`${list.length} ${lang} programs`, async () => {
      expect(list.length).toBeGreaterThanOrEqual(lang === "C" ? 12 : 6);
      const failures: string[] = [];
      let values = 0;
      for (const p of list) {
        const { r, trace } = await withValues(p.name, p.src, p.stdin);
        expect(trace.values!.cut, p.id).toBeNull();
        const o = oracle(p, r.stdout, trace);
        expect(o.values, `${p.id} printed probes`).toBeGreaterThan(0);
        values += o.values;
        failures.push(...o.failures);
      }
      expect(failures).toEqual([]);
      expect(values).toBeGreaterThan(lang === "C" ? 100 : 40);
    }, 600_000);
  }
});

// ---------------------------------------------------------------- security

describe("values: security", () => {
  withCompiler("a program that calls decl itself with wild slots, addresses, sizes and kinds, and floods it: refused, bounded, and only the table's names", async () => {
    const src = `#include <stdio.h>
__attribute__((import_module("execflow"), import_name("line"))) int L(int);
__attribute__((import_module("execflow"), import_name("enter"))) int E(int);
__attribute__((import_module("execflow"), import_name("leave"))) void X(int);
__attribute__((import_module("execflow"), import_name("decl"))) void D(int, void *, int, int);
int main(void) {
    int i;
    int secret = 41;
    D(0, &secret, 4, 1);
    E(0);
    D(0, &secret, 4, 1);
    D(5, &secret, 4, 1); D(-1, &secret, 4, 1); D(1 << 30, &secret, 4, 1);
    D(0, (void *)0, 4, 1); D(0, (void *)-8, 8, 1); D(0, (void *)0x7ffffff0, 4, 1);
    D(0, &secret, 3, 1); D(0, &secret, 4, 9); D(0, &secret, 4, -1); D(0, &secret, 1 << 30, 1); D(0, &secret, 8, 5);
    for (i = 0; i < 1000000; i++) D(i & 63, &secret, 4, i & 7);
    for (i = 0; i < 1000; i++) { E(0); D(0, &secret, 4, 1); }
    for (i = 0; i < 20000; i++) L(3);
    printf("survived\\n");
    return 0;
}
`;
    const b = await build({ files: [["evil.c", src]] });
    expect(b.ok, b.text).toBe(true);
    const codes = [{ name: "main", line: 6 }];
    const values: StepsValues = { vars: [[{ name: "secret", flags: 0 }]], rows: [[3, 1, 0, 0]] };
    const r = runWasm(b.wasm!, "", { codes, lines: 20, values });
    expect(r.stdout).toBe("survived\n");
    expect(r.crash).toBeUndefined();
    // Refused: everything but slot 0 with a real address and a fitting size (kind 0, a type stage 1
    // doesn't show, is ignored without counting).
    expect(r.valuesHead![2]).toBeGreaterThan(800_000);
    // The records fit in the pool (a fixed buffer), and stop at the cap.
    expect(r.valuesHead![0]).toBeLessThanOrEqual(VALUES_BYTES / 4 - VALUES_HEAD);
    const v = r.trace!.values!;
    expect(v.names.every((n) => n === "secret")).toBe(true);
    expect(v.texts.every((t) => ascii(t) && [...t].length <= VALUE_TEXT)).toBe(true);
    expect(v.cut).toBe(VALUE_STEPS);
  }, 300_000);

  withCompiler("a values buffer tampered with after the run: the page reads up to the first bad record and marks the rest unknown", async () => {
    const src = C(`int main(void) {
    int a = 1;
    a++;
    a++;
    a++;
    a++;
    printf("%d\\n", a);
    return 0;
}
`);
    const built = await build({ files: [["t.c", src]], steps: true, values: true });
    expect(built.ok, built.text).toBe(true);
    const unit = built.steps!;
    const r = runWasm(built.wasm!, "", unit);
    const good = r.trace!.values!;
    expect(good.cut).toBeNull();
    expect(good.texts).toEqual(["1", "2", "3", "4", "5"]);

    // Synthetic buffers in the host's layout, read against the real trace shape.
    const trace = { calls: r.trace!.calls, events: r.trace!.events };
    const pairs = trace.events.length / 2;
    const rawIndex = Int32Array.from({ length: pairs }, (_, i) => i);
    const map = unit.values!;
    const read = (records: number[], used = records.length, poolCut = -1) => {
      const buf = new ArrayBuffer(VALUES_BYTES);
      const head = new Int32Array(buf, 0, VALUES_HEAD);
      head[0] = used;
      head[1] = poolCut;
      new Int32Array(buf, 4 * VALUES_HEAD).set(records);
      return readValues(buf, map, trace, rawIndex)!;
    };
    const slot = map.vars[0].findIndex((x) => x.name === "a");
    const rec = (event: number, value: number, kind: number = KIND.signed, size = 4, s = slot) => [event, s | (size << 8) | (kind << 16), value];
    const ok = read([...rec(1, 10), ...rec(2, 11)]);
    expect(ok.cut).toBeNull();
    expect(ok.texts).toEqual(["10", "11"]);
    const cases: [string, number[]][] = [
      ["a slot the function doesn't have", [...rec(1, 10), ...rec(2, 11, KIND.signed, 4, 31)]],
      ["a size its kind can't have", [...rec(1, 10), ...rec(2, 11, KIND.signed, 3)]],
      ["an unknown kind", [...rec(1, 10), ...rec(2, 11, 9)]],
      ["events out of order", [...rec(2, 10), ...rec(1, 11)]],
      ["an event past the trace", [...rec(1, 10), ...rec(pairs + 5, 11)]],
      ["unknown flags", [...rec(1, 10), 2, slot | (4 << 8) | (1 << 16) | (7 << 24), 11]],
      ["a record cut short", [...rec(1, 10), 2, slot | (8 << 8) | (1 << 16)]],
    ];
    for (const [what, records] of cases) {
      const v = read(records);
      // Out of order: the first record (event 2) is good, so unknown from the event after it.
      expect(v.cut, what).toBe(what === "events out of order" ? 3 : 2);
      expect(v.texts, what).toEqual(["10"]);
      expect(v.names, what).toEqual(["a"]);
    }
    // A count past the pool, or negative: clamped, never a read outside the buffer.
    expect(() => read([...rec(1, 10)], 1 << 30)).not.toThrow();
    expect(read([...rec(1, 10)], -5).deltas.length).toBe(0);
    // The host's pool cut: values stop at that event.
    expect(read([...rec(1, 10), ...rec(3, 12)], 6, 3).cut).toBe(3);
    // A buffer too small is no values at all.
    expect(readValues(new ArrayBuffer(16), map, trace, rawIndex)).toBeUndefined();
    // A table that doesn't check out drops the values, not the trace.
    const steps = new ArrayBuffer(STEPS_BYTES);
    const t = readStepsTrace(steps, unit.codes, unit.lines, { buffer: new ArrayBuffer(VALUES_BYTES), map: { vars: [[{ name: "<b>", flags: 0 }]], rows: [[]] } });
    expect(t?.values).toBeUndefined();
  }, 120_000);

  it("the budget: values stop, marked unknown, once Python's limit on changes is reached", () => {
    // One call, 10,000 line events, 32 doubles changing at each one (more changes than the limit).
    const pairs = 10_000;
    const events = new Int32Array(2 * pairs);
    for (let i = 0; i < pairs; i++) events[2 * i + 1] = 2;
    const trace = { calls: Int32Array.of(0), events };
    const map: StepsValues = { vars: [Array.from({ length: 32 }, (_, i) => ({ name: `v${i}`, flags: 0 }))], rows: [[2, -1, 0, 0]] };
    const records: number[] = [];
    for (let e = 0; e < pairs && records.length < 500_000; e++) for (let s = 0; s < 32; s++) records.push(e, s | (4 << 8) | (KIND.signed << 16), e * 32 + s);
    const buf = new ArrayBuffer(VALUES_BYTES);
    const head = new Int32Array(buf, 0, VALUES_HEAD);
    head[0] = records.length;
    head[1] = -1;
    new Int32Array(buf, 4 * VALUES_HEAD).set(records);
    const v = readValues(buf, map, trace, Int32Array.from({ length: pairs }, (_, i) => i))!;
    expect(v.cut).not.toBeNull();
    expect(v.deltas.length / 3).toBeLessThanOrEqual(Math.floor(2_000_000 / 12));
    for (let d = 0; d < v.deltas.length; d += 3) expect(v.deltas[d]).toBeLessThan(v.cut!);
  });
});
