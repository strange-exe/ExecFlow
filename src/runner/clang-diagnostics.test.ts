import { describe, expect, it } from "vitest";
import type { ToolDiagnostic, WorkspaceFile } from "../core/types";
import {
  cleanToolOutput, dedupeDiagnostics, parseClangOutput, parseLldOutput, symbolSearchName, systemHeaderName, unescapeClang, workspaceMap,
} from "./clang-diagnostics";
import { includeClosure } from "./cpp-build";

// Real output of the shipped clang 22 / wasm-ld 22 (the C/C++ pack, scripts/fetch-clang.mjs), captured
// with the worker's exact flags by a capture harness kept outside the repo, which runs the pack in
// Node as src/workers/clang.worker.ts does: { files, units: [{ unit, object, ok, output }], link? }.
// The first set was captured with clang 8 and again with clang 22 in 0.17.0; the c22-, cpp22- and
// lld22- ones were added from clang 22.1.0 (2026-12-01) and name it in "toolchain".
interface Fixture {
  name: string;
  files: Record<string, string>;
  units: { unit: string; object: string; ok: boolean; output: string }[];
  link?: { ok: boolean; output: string };
}
const fixtures = import.meta.glob<Fixture>("./__fixtures__/*.json", { eager: true, import: "default" });
const fixture = (name: string): Fixture => {
  const f = fixtures[`./__fixtures__/${name}.json`];
  if (!f) throw new Error(`no fixture ${name}`);
  return f;
};

function compile(name: string): ToolDiagnostic[] {
  const f = fixture(name);
  const map = workspaceMap(Object.keys(f.files));
  return dedupeDiagnostics(f.units.flatMap((u) => {
    const parsed = parseClangOutput(cleanToolOutput(u.output).text, map, `/w/${u.unit}`);
    expect(parsed.unparsed, `${name}: every line understood`).toEqual([]);
    return parsed.diagnostics;
  }));
}

function link(name: string): ToolDiagnostic[] {
  const f = fixture(name);
  const files = new Map<string, WorkspaceFile>(Object.entries(f.files).map(([path, text]) => [path, { path, text }]));
  const root = f.units[0].unit.includes("/") ? f.units[0].unit.slice(0, f.units[0].unit.lastIndexOf("/")) : "";
  const objects = new Map(f.units.map((u) => [u.object, u.unit]));
  const parsed = parseLldOutput(cleanToolOutput(f.link!.output).text, {
    unitOfObject: (o) => objects.get(o) ?? null,
    text: (p) => files.get(p)?.text,
    includesOf: (u) => includeClosure(u, files, root),
  });
  expect(parsed.unparsed).toEqual([]);
  return parsed.diagnostics;
}

const at = (d: ToolDiagnostic) => `${d.path}:${d.line}:${d.col ?? ""}${d.endCol !== undefined ? `-${d.endLine}:${d.endCol}` : ""}`;

describe("clang output", () => {
  it("reads errors, warnings, flags and a fix-it (UTF-8 byte columns, base 1)", () => {
    const d = compile("c-errors");
    // (clang skips -Wunused-variable in a function that has errors)
    expect(d.map((x) => [x.severity, at(x), x.message])).toEqual([
      ["error", "a/main.c:5:24", "expected ';' after expression"],
      ["error", "a/main.c:6:10-6:11", "use of undeclared identifier 'x'"],
    ]);
    // An error since clang 15 (it was a warning in clang 8): int i = "text";
    expect(compile("warnings-notes-fixits").find((x) => x.code === "-Wint-conversion")).toMatchObject({ severity: "error", line: 6, col: 7, endLine: 6, endCol: 17 });
    const semi = d.find((x) => x.message.startsWith("expected ';'"))!;
    expect(semi.fixes).toEqual([{ path: "a/main.c", line: 5, col: 24, endLine: 5, endCol: 24, unit: "utf8-byte", base: 1, insert: ";" }]);
    expect(d.every((x) => x.unit === "utf8-byte" && x.base === 1 && x.source === "clang")).toBe(true);
  });

  it("puts an error inside a header on the header, says where it was included, and reports it once for two units", () => {
    const d = compile("header-error-two-units");
    const err = d.filter((x) => x.message === "expected expression");
    expect(err).toHaveLength(1);
    expect(at(err[0])).toBe("b/util.h:4:12");
    expect(err[0].notes).toEqual([{ path: "b/main.c", line: 1, unit: "utf8-byte", base: 1, message: "included from here" }]);
    const warn = d.find((x) => x.severity === "warning")!;
    expect(at(warn)).toBe("b/util.h:5:17");
    expect(warn.fixes?.[0]).toMatchObject({ path: "b/util.h", line: 5, col: 17, insert: ";" });
  });

  it("normalises ../ in include paths and keeps the include chain (innermost first)", () => {
    const [d] = compile("nested-include");
    expect(at(d)).toBe("c/lib/inner.h:1:33-1:47");
    expect(d.notes?.map((n) => `${n.path}:${n.line}`)).toEqual(["c/inc/outer.h:1", "c/main.c:1"]);
  });

  it("keeps byte columns after non-ASCII text, with the highlighted range", () => {
    const [d] = compile("utf8-column");
    expect(d.message).toBe("invalid operands to binary expression ('const char *' and 'double')");
    const line = fixture("utf8-column").files["d/main.c"].split("\n")[2];
    const bytes = new TextEncoder().encode(line);
    // col is the 1-based byte column of "+"; the range ends after "1.5".
    expect(new TextDecoder().decode(bytes.slice(d.col! - 1, d.col!))).toBe("+");
    expect(new TextDecoder().decode(bytes.slice(d.col! - 1, d.endCol! - 1))).toBe("+ 1.5");
    expect(d.col).toBeGreaterThan(line.indexOf("+") + 1); // bytes, not UTF-16 units
  });

  it("decodes non-ASCII identifiers in messages as UTF-8 (no mojibake)", () => {
    const [d] = compile("utf8-identifier");
    expect(d.message).toBe(`use of undeclared identifier 'na${String.fromCodePoint(0xef)}ve'`);
  });

  it("keeps notes with their own locations; note fix-its (alternatives) are not applied with the warning", () => {
    const d = compile("warnings-notes-fixits");
    const conflict = d.find((x) => x.message === "conflicting types for 'f'")!;
    expect(conflict.notes).toEqual([{ path: "f/main.c", line: 3, col: 5, unit: "utf8-byte", base: 1, message: "previous definition is here" }]);
    const parens = d.find((x) => x.code === "-Wparentheses")!;
    expect(parens.notes?.map((n) => n.message)).toEqual([
      "place parentheses around the assignment to silence this warning",
      "use '==' to turn this assignment into an equality comparison",
    ]);
    expect(parens.fixes).toBeUndefined();
    expect(d.some((x) => x.code === "-Wimplicit-function-declaration")).toBe(true);
    // clang 22 names the -Wformat subgroup ("-Wformat-insufficient-args").
    expect(d.some((x) => x.code?.startsWith("-Wformat"))).toBe(true);
  });

  it("shows notes from system headers by header name, without a workspace path", () => {
    const d = compile("cpp-class-header");
    expect(at(d[0])).toBe("g/shape.h:5:42");
    expect(d[0].notes?.[0]).toMatchObject({ path: "g/main.cpp", line: 3, message: "included from here" });
    const conv = d.find((x) => x.message.startsWith("no viable conversion"))!;
    expect(at(conv)).toBe("g/main.cpp:7:15-7:20");
    expect(conv.notes?.[0]).toMatchObject({ path: null, message: expect.stringMatching(/^<string>:\d+: candidate constructor not viable/) });
  });

  it("moves an error inside the standard library to the user's line that led there, once", () => {
    const d = compile("cpp-template-sort");
    expect(d).toHaveLength(1);
    expect(at(d[0])).toBe("h/main.cpp:6:8");
    expect(d[0].message).toMatch(/^invalid operands to binary expression \('const P' and 'const P'\) \(and \d+ more errors inside the standard library\)$/);
    // libc++ 22 keeps <algorithm>'s code in internal parts: the note names both, with the part's line.
    expect(d[0].notes?.[0].message).toMatch(/^reported inside <algorithm> \(__algorithm\/[a-z_]+\.h\), line \d+$/);
  });

  it("reads messages without a location", () => {
    const d = compile("too-many-errors");
    const last = d[d.length - 1];
    expect(last).toMatchObject({ path: null, severity: "error", message: "too many errors emitted, stopping now", code: "-ferror-limit=" });
    expect(d.filter((x) => x.path === "j/main.c")).toHaveLength(50);
    // clang 8 failed in its backend on thread_local ("Cannot select: GlobalTLSAddress"); clang 22 compiles it.
    expect(compile("backend-thread-local")).toEqual([]);
    const backend = parseClangOutput("error: error in backend: Cannot select: t1: i32 = GlobalTLSAddress\nIn function: __original_main\n", workspaceMap([]), "/w/m/main.cpp");
    expect(backend.diagnostics).toHaveLength(1);
    expect(backend.diagnostics[0]).toMatchObject({ path: null, severity: "error" });
  });

  it("handles missing headers, macro notes and paths with spaces", () => {
    expect(compile("include-not-found").map((x) => [at(x), x.message])).toEqual([["k/main.c:2:10-2:21", "'missing.h' file not found"]]);
    const [macro] = compile("macro-expansion");
    expect(at(macro)).toBe("l/main.c:3:10-3:18");
    expect(macro.notes).toEqual([{ path: "l/main.c", line: 1, col: 31, endLine: 1, endCol: 38, unit: "utf8-byte", base: 1, message: "expanded from macro 'TWICE'" }]);
    expect(compile("space-in-path").map(at)).toEqual(["my prog/main.c:2:36-2:40"]);
  });

  it("removes the toolchain's own wrapper and recognises a crash of the tool itself", () => {
    expect(cleanToolOutput("x\n\x1b[91mError: process exited with code 1.\x1b[0m\n")).toEqual({ text: "x\n", internalError: null });
    const crash = cleanToolOutput("\x1b[91mError: memory access out of bounds\nRuntimeError: memory access out of bounds\n    at wasm://wasm/1\x1b[0m\n");
    expect(crash).toEqual({ text: "", internalError: "memory access out of bounds" });
  });

  it("unescapes fix-it text (octal UTF-8 bytes, quotes, backslashes)", () => {
    expect(unescapeClang("h\\303\\251llo \\\"q\\\" a\\\\b\\n")).toBe(`h${String.fromCodePoint(0xe9)}llo "q" a\\b\n`);
    const out = parseClangOutput(
      '/w/a.c:1:5: error: x\n int a\n     ^\n     ;\nfix-it:"/w/a.c":{1:5-1:5}:"\\342\\202\\254"\n',
      workspaceMap(["a.c"]), "/w/a.c",
    );
    expect(out.diagnostics[0].fixes?.[0].insert).toBe(String.fromCodePoint(0x20ac));
  });

  it("is not fooled by a source line that looks like a diagnostic", () => {
    const fake = "/w/a.c:9:9: error: fake";
    const out = parseClangOutput(`/w/a.c:2:1: error: real\n ${fake}\n ^\n`, workspaceMap(["a.c"]), "/w/a.c");
    expect(out.diagnostics.map((d) => d.message)).toEqual(["real"]);
  });

  it("skips a snippet that runs over several source lines, each with its own marker line (clang 17 and later)", () => {
    // A range that ends on a later line: both lines are printed, the caret on the first.
    // A call whose arguments take three lines: the caret is on the last, and the line between has an empty marker.
    expect(compile("c22-multiline").map((x) => [x.severity, at(x), x.message, x.notes?.map((n) => `${n.line}:${n.col} ${n.message}`)])).toEqual([
      ["error", "r/main.c:5:13-6:8", "invalid operands to binary expression ('struct P' and 'int')", undefined],
      ["error", "r/main.c:9:15-9:16", "too many arguments to function call, expected 2, have 3", ["2:5 'add' declared here"]],
      ["error", "r/main.c:12:3", "expected ')'", ["10:11 to match this '('"]],
    ]);
    // The same shapes by hand: a fix-it line after the last marker, and a diagnostic right after.
    const out = parseClangOutput(
      "/w/a.c:3:5:{1:3-1:6}{3:5-3:6}: error: first\n   f(1,\n   ~~~\n     2,\n \n     3);\n     ^\n     ;\nfix-it:\"/w/a.c\":{3:5-3:5}:\";\"\n/w/a.c:4:1: warning: second\n x\n ^\n",
      workspaceMap(["a.c"]), "/w/a.c",
    );
    expect(out.unparsed).toEqual([]);
    expect(out.diagnostics.map((d) => [d.message, d.line, d.fixes?.length ?? 0])).toEqual([["first", 3, 1], ["second", 4, 0]]);
    // The insertion line under the first of two rows.
    const mid = parseClangOutput("/w/a.c:1:3:{1:3-2:2}: error: a\n f(\n   ^\n   ;\n )\n ~\nfix-it:\"/w/a.c\":{1:3-1:3}:\";\"\n", workspaceMap(["a.c"]), "/w/a.c");
    expect(mid.unparsed).toEqual([]);
    expect(mid.diagnostics.map((d) => [d.message, d.fixes?.length])).toEqual([["a", 1]]);
    // Fewer rows than the range covers: the next diagnostic (on an empty source line, so its own
    // snippet is a space and a marker) is never taken for this one's second row.
    const next = parseClangOutput("/w/a.c:2:1:{1:1-2:2}: error: a\n x\n ^\n/w/a.c:5:1: error: b\n \n ^\n", workspaceMap(["a.c"]), "/w/a.c");
    expect(next.unparsed).toEqual([]);
    expect(next.diagnostics.map((d) => [d.message, d.line])).toEqual([["a", 2], ["b", 5]]);
  });

  it("leaves lines that only look like a snippet where no caret follows (nothing is skipped unseen)", () => {
    // No caret anywhere below the header: not a snippet, so the lines are kept as not understood.
    const out = parseClangOutput("/w/a.c:1:1: error: real\n odd\n ~~~\n", workspaceMap(["a.c"]), "/w/a.c");
    expect(out.diagnostics.map((d) => d.message)).toEqual(["real"]);
    expect(out.unparsed).toEqual([" odd", " ~~~"]);
  });

  it("reads clang 22's words for a beginner's C mistakes, with notes that have no snippet", () => {
    const d = compile("c22-undeclared");
    expect(d.map((x) => [at(x), x.message, x.code])).toEqual([
      ["p/main.c:4:3", "call to undeclared library function 'printf' with type 'int (const char *, ...)'; ISO C99 and later do not support implicit function declarations", "-Wimplicit-function-declaration"],
      ["p/main.c:4:18-4:23", "use of undeclared identifier 'cuont'", undefined],
      ["p/main.c:5:16", "too few arguments to function call, expected 2, have 1", undefined],
      ["p/main.c:6:9-6:17", "incompatible integer to pointer conversion initializing 'char *' with an expression of type 'int'", "-Wint-conversion"],
      ["p/main.c:8:9", "cannot assign to variable 'limit' with const-qualified type 'const int'", undefined],
      ["p/main.c:12:2", "expected '}'", undefined],
    ]);
    expect(d.every((x) => x.severity === "error")).toBe(true);
    // The note that names the header has no source snippet: the next diagnostic follows it directly.
    expect(d[0].notes).toEqual([{ path: "p/main.c", line: 4, col: 3, unit: "utf8-byte", base: 1, message: "include the header <stdio.h> or explicitly provide a declaration for 'printf'" }]);
    expect(d[5].notes?.map((n) => `${n.line}:${n.col} ${n.message}`)).toEqual(["2:16 to match this '{'"]);
  });

  it("reads clang 22's warnings: flags, two ranges, and a note's fix-it kept apart from the warning's own", () => {
    const d = compile("c22-warnings");
    expect(d.every((x) => x.severity === "warning" && x.path === "q/main.c")).toBe(true);
    expect(d.map((x) => `${x.line} ${x.code}`)).toEqual([
      "4 -Wunused-but-set-variable", "6 -Wreturn-type", "5 -Wuninitialized", "13 -Wformat", "14 -Wformat", "15 -Wformat",
      "17 -Wstring-compare", "9 -Wunused-variable", "16 -Wsign-compare", "16 -Warray-bounds", "13 -Wuninitialized",
    ]);
    expect(d[1].message).toBe("non-void function does not return a value");
    // "%s" for an int: the warning's own fix-it replaces the conversion.
    expect(d[4].fixes).toEqual([{ path: "q/main.c", line: 14, col: 11, endLine: 14, endCol: 13, unit: "utf8-byte", base: 1, insert: "%d" }]);
    // " = 0" belongs to the note (one way to silence it), so it is not applied with the warning.
    expect(d[2].fixes).toBeUndefined();
    expect(d[2].notes?.map((n) => `${n.line}:${n.col} ${n.message}`)).toEqual(["4:10 initialize the variable 'sum' to silence this warning"]);
    // The caret is before the first range: the span runs to the end of the last one.
    expect(at(d[8])).toBe("q/main.c:16:21-16:27");
  });

  it("reads clang 22's C++ mistakes: a suggested std:: name with its fix-it, and notes inside the library", () => {
    const d = compile("cpp22-beginner");
    expect(d.map((x) => [at(x), x.message])).toEqual([
      ["s/main.cpp:8:2", "expected ';' after class"],
      ["s/main.cpp:11:3", "use of undeclared identifier 'cout'; did you mean 'std::cout'?"],
      ["s/main.cpp:11:18-11:22", "use of undeclared identifier 'endl'; did you mean 'std::endl'?"],
      ["s/main.cpp:12:5", "no member named 'z' in 'Point'"],
      ["s/main.cpp:13:5", "'secret' is a private member of 'Point'"],
      ["s/main.cpp:14:10", "too few arguments to function call, single argument 'dx' was not specified"],
      ["s/main.cpp:15:15-15:20", "no viable conversion from 'int' to 'std::string' (aka 'basic_string<char>')"],
      ["s/main.cpp:16:7-16:18", "cannot initialize a variable of type 'int' with an lvalue of type 'const char[6]'"],
    ]);
    expect(d[1].fixes).toEqual([{ path: "s/main.cpp", line: 11, col: 3, endLine: 11, endCol: 7, unit: "utf8-byte", base: 1, insert: "std::cout" }]);
    expect(d[1].notes).toEqual([{ path: null, line: 1, unit: "utf8-byte", base: 1, message: "<iostream>:57: 'std::cout' declared here" }]);
    expect(d[2].notes?.[0].message).toMatch(/^<ostream> \(__ostream\/basic_ostream\.h\):\d+: 'std::endl' declared here$/);
    expect(d[6].notes).toHaveLength(6);
    expect(d[6].notes?.every((n) => n.path === null && /^<string>:\d+: /.test(n.message))).toBe(true);
  });

  it("keeps an error with dozens of candidate notes to twelve and says how many more there were", () => {
    const d = compile("cpp22-no-operator");
    expect(d.map((x) => [at(x), x.message])).toEqual([
      ["t/main.cpp:7:13-7:17", "invalid operands to binary expression ('ostream' (aka 'basic_ostream<char>') and 'std::vector<int>')"],
      ["t/main.cpp:8:12-8:16", "invalid operands to binary expression ('istream' (aka 'basic_istream<char>') and 'Point')"],
      ["t/main.cpp:9:5", "no member named 'push' in 'std::vector<int>'"],
    ]);
    for (const x of d.slice(0, 2)) {
      expect(x.notes).toHaveLength(13);
      expect(x.notes?.[12].message).toMatch(/^\(\d+ more notes\)$/);
    }
  });

  it("puts an error in your own template on its line, with the call that asked for it as a note", () => {
    const d = compile("cpp22-template-instantiation");
    expect(d.map((x) => [at(x), x.message, x.notes?.map((n) => `${n.path}:${n.line} ${n.message}`)])).toEqual([
      ["u/main.cpp:7:3-7:10", "no matching function for call to 'biggest'", ["u/show.h:8 candidate template ignored: deduced conflicting types for parameter 'T' ('int' vs. 'double')"]],
      ["u/show.h:5:21-5:26", "member reference base type 'const int' is not a structure or union", ["u/main.cpp:4 in instantiation of function template specialization 'show<int>' requested here"]],
      ["u/show.h:8:32-8:35", "invalid operands to binary expression ('Point' and 'Point')", ["u/main.cpp:1 included from here", "u/main.cpp:6 in instantiation of function template specialization 'biggest<Point>' requested here"]],
    ]);
  });

  it("reads C++20's messages: an unsatisfied concept's chain of reasons, consteval and static_assert", () => {
    const d = compile("cpp22-concepts");
    expect(d.map((x) => [at(x), x.message])).toEqual([
      ["v/main.cpp:11:3-11:8", "no matching function for call to 'twice'"],
      ["v/main.cpp:13:13", "call to consteval function 'square' is not a constant expression"],
      ["v/main.cpp:14:17-14:33", "static assertion failed due to requirement 'sizeof(int) == 8': int must be 8 bytes"],
    ]);
    expect(d[0].notes?.map((n) => `${n.path ?? ""}:${n.path ? n.line : ""} ${n.message}`)).toEqual([
      "v/main.cpp:6 candidate template ignored: constraints not satisfied [with T = std::string]",
      "v/main.cpp:5 because 'std::string' (aka 'basic_string<char>') does not satisfy 'Number'",
      "v/main.cpp:4 because 'std::string' does not satisfy 'integral'",
      ": <concepts> (__concepts/arithmetic.h):28: because 'is_integral_v<std::string>' evaluated to false",
      "v/main.cpp:4 and 'std::string' does not satisfy 'floating_point'",
      ": <concepts> (__concepts/arithmetic.h):37: because 'is_floating_point_v<std::string>' evaluated to false",
    ]);
    // A message's own "[with T = ...]" is not a warning flag.
    expect(d[0].code).toBeUndefined();
    expect(d[2].notes?.map((n) => n.message)).toEqual(["expression evaluates to '4 == 8'"]);
  });

  it("reads clang 22's C++ warnings, with a warning's two fix-its applied together", () => {
    const d = compile("cpp22-warnings");
    expect(d.map((x) => `${x.line} ${x.code}`)).toEqual([
      "11 -Wreorder-ctor", "17 -Wreturn-type", "23 -Wdelete-non-abstract-non-virtual-dtor", "24 -Wunused-variable",
      "18 -Wunused-parameter", "18 -Wunused-parameter", "20 -Wsign-compare", "9 -Wunused-private-field",
    ]);
    expect(d.every((x) => x.severity === "warning")).toBe(true);
    expect(d[0].fixes?.map((f) => `${f.col}-${f.endCol} ${f.insert}`)).toEqual(["22-27 side(s)", "29-36 id(1)"]);
    expect(d[1].message).toBe("non-void function does not return a value in all control paths");
  });

  it("names system headers, and the header a libc++ internal part belongs to", () => {
    expect(systemHeaderName("/sysroot/include/wasm32-wasip1/eh/c++/v1/vector")).toBe("<vector>");
    expect(systemHeaderName("/sysroot/include/wasm32-wasip1/stdio.h")).toBe("<stdio.h>");
    expect(systemHeaderName("/usr/include/stddef.h")).toBe("<stddef.h>");
    expect(systemHeaderName("/ce/include/bits/stdc++.h")).toBe("<bits/stdc++.h>");
    expect(systemHeaderName("/sysroot/include/wasm32-wasip1/eh/c++/v1/__algorithm/comp.h")).toBe("<algorithm> (__algorithm/comp.h)");
    expect(systemHeaderName("/sysroot/include/wasm32-wasip1/eh/c++/v1/__math/traits.h")).toBe("<cmath> (__math/traits.h)");
    // An internal part with no header of its own keeps its path.
    expect(systemHeaderName("/sysroot/include/wasm32-wasip1/eh/c++/v1/__config")).toBe("<__config>");
    expect(systemHeaderName("/sysroot/include/wasm32-wasip1/eh/c++/v1/__fwd/string.h")).toBe("<__fwd/string.h>");
  });
});

describe("wasm-ld output", () => {
  it("locates undefined symbols at their first use in the unit (heuristic)", () => {
    const d = link("lld-undefined-c");
    expect(d.map((x) => [x.message, at(x), x.heuristic])).toEqual([
      ["undefined symbol: twice", "n/main.c:5:10-5:15", true],
      ["undefined symbol: helper", "n/main.c:6:9-6:15", true],
    ]);
    expect(d[0].unit).toBe("utf16");
  });

  it("finds a C++ call to a C function", () => {
    const d = link("lld-extern-c");
    expect(d.map((x) => [x.message, at(x)])).toEqual([["undefined symbol: add(int, int)", "o/main.cpp:4:22-4:25"]]);
  });

  it("marks both definitions of a duplicate symbol", () => {
    expect(link("lld-duplicate").map((x) => [at(x), x.message])).toEqual([
      ["p/main.c:1:4-1:9", "duplicate symbol: value (defined in p/main.c and p/other.c)"],
      ["p/other.c:1:4-1:9", "duplicate symbol: value (defined in p/main.c and p/other.c)"],
    ]);
    // A definition in a header is reported once, in the header.
    expect(link("lld-header-definition").map(at)).toEqual(["r/counter.h:1:4-1:11"]);
  });

  it("has nothing to say about a missing main any more: wasi-libc's weak start-up symbols let it link", () => {
    // The worker finds it in the objects instead (wasm-object.ts, its test) and reports
    // "undefined symbol: main" itself, the way clang 8's wasm-ld did.
    expect(link("lld-no-main")).toEqual([]);
  });

  it("finds the class of a missing vtable and C++ methods and templates", () => {
    const vt = link("lld-vtable");
    expect(vt.map((x) => [x.message, at(x)])).toEqual([
      ["undefined symbol: vtable for Shape", "t/main.cpp:1:0-1:12"],
      ["undefined symbol: Shape::area() const", "t/main.cpp:7:11-7:15"],
    ]);
    const methods = link("lld-cpp-method");
    expect(methods.map((x) => [x.message, at(x)])).toEqual([
      ["undefined symbol: ns::A::f(int) const", "u/main.cpp:4:11-4:12"],
      ["undefined symbol: int ns::g<int>(int)", "u/main.cpp:4:22-4:23"],
    ]);
  });

  it("reads wasm-ld 22's warning for a function declared with other types than it is defined with, at the call", () => {
    // It still links (the fixture's link is ok): the worker's own check says what happens next.
    expect(fixture("lld22-signature-mismatch").link?.ok).toBe(true);
    expect(link("lld22-signature-mismatch").map((x) => [x.severity, at(x), x.message, x.heuristic])).toEqual([
      ["warning", "x/main.c:4:17-4:21", "function signature mismatch: area ((i32, i32) -> i32 in x/main.c, (f64) -> f64 in x/area.c)", true],
    ]);
  });

  it("finds a static member, a constructor, a destructor and a template that were declared and never defined", () => {
    const d = link("lld22-static-member");
    expect(d.every((x) => x.severity === "error" && x.source === "wasm-ld")).toBe(true);
    expect(d.map((x) => [x.message, at(x)])).toEqual([
      ["undefined symbol: Counter::Counter()", "y/main.cpp:4:2-4:9"],
      ["undefined symbol: Counter::reset()", "y/main.cpp:5:11-5:16"],
      ["undefined symbol: limit", "y/main.cpp:6:26-6:31"],
      ["undefined symbol: Counter::count", "y/main.cpp:6:18-6:23"],
      ["undefined symbol: int half<int>(int)", "y/main.cpp:6:34-6:38"],
      // Never written in main.cpp (the object's end of scope calls it): its declaration, and wasm-ld
      // says it for each of the two destructors the compiler makes (the worker drops the repeat).
      ["undefined symbol: Counter::~Counter()", "y/counter.h:6:2-6:10"],
      ["undefined symbol: Counter::~Counter()", "y/counter.h:6:2-6:10"],
    ]);
    expect(dedupeDiagnostics(d)).toHaveLength(6);
  });

  it("drops lld's repeat of a duplicate main (__original_main)", () => {
    const out = parseLldOutput("wasm-ld: error: duplicate symbol: __original_main\n>>> defined in /o/a.o\n>>> defined in /o/b.o\n", {
      unitOfObject: () => null, text: () => undefined, includesOf: () => [],
    });
    expect(out.diagnostics).toEqual([]);
  });

  it("names the search target of demangled symbols", () => {
    expect(symbolSearchName("gets")).toEqual({ name: "gets", kind: "plain" });
    expect(symbolSearchName("add(int, int)")).toEqual({ name: "add", kind: "function" });
    expect(symbolSearchName("ns::A::f(int) const").name).toBe("f");
    expect(symbolSearchName("int ns::g<int>(int)").name).toBe("g");
    expect(symbolSearchName("Shape::~Shape()").name).toBe("~Shape");
    expect(symbolSearchName("operator<<(std::ostream&, X const&)").name).toBe("operator<<");
    expect(symbolSearchName("X::operator()(int)").name).toBe("operator()");
    expect(symbolSearchName("typeinfo for ns::Base<int>")).toEqual({ name: "Base", kind: "class" });
  });
});
