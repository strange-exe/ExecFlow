// How a practice check compares output (check-compare.ts): the rule, the whitespace it names in
// words, and the line diff with its size cap and fallback.
import { describe, expect, it } from "vitest";
import { compareOutput, COMPARE_RULE, diffLines, diffView, MAX_DIFF_CELLS, outputLines, type DiffRow } from "./check-compare";

const kinds = (rows: readonly DiffRow[]) => rows.map((r) => `${r.kind === "same" ? " " : r.kind === "expected" ? "-" : "+"}${r.text}`);

describe("the comparison rule", () => {
  it("is one plain sentence naming what doesn't count", () => {
    expect(COMPARE_RULE).toMatch(/^A case passes when/);
    expect(COMPARE_RULE).toMatch(/end of a line/);
    expect(COMPARE_RULE).toMatch(/CRLF/);
    expect(COMPARE_RULE).toMatch(/final newline/);
    expect(COMPARE_RULE.split(". ").length).toBe(1);
  });

  it("reads output as lines: Windows line endings, spaces and tabs at line ends and one final newline go", () => {
    expect(outputLines("")).toEqual([]);
    expect(outputLines("\n")).toEqual([]);
    expect(outputLines("7")).toEqual(["7"]);
    expect(outputLines("7\n")).toEqual(["7"]);
    expect(outputLines("a \t\r\nb  \r\n")).toEqual(["a", "b"]);
    expect(outputLines("x\n\n")).toEqual(["x", ""]);
    expect(outputLines("  lead")).toEqual(["  lead"]);
  });
});

describe("comparing output", () => {
  it("passes on exact output", () => {
    expect(compareOutput("7\n", "7\n")).toMatchObject({ pass: true, ignored: [], hints: [] });
    expect(compareOutput("", "")).toMatchObject({ pass: true, ignored: [] });
  });

  it("passes when only ignored whitespace differs, and names each difference in words", () => {
    const trailing = compareOutput("Sum: 7\nDone\n", "Sum: 7  \nDone\t\n");
    expect(trailing.pass).toBe(true);
    expect(trailing.ignored).toEqual(["Spaces or tabs at the end of 2 lines differ (lines 1 and 2)."]);
    const crlf = compareOutput("7\n", "7\r\n");
    expect(crlf).toMatchObject({ pass: true, ignored: ["Your output uses Windows line endings (CRLF); the expected output uses LF."] });
    expect(compareOutput("7\r\n", "7\n").ignored).toEqual(["The expected output uses Windows line endings (CRLF); your output uses LF."]);
    expect(compareOutput("7\n", "7").ignored).toEqual(["Your output has no newline at its end; the expected output has one."]);
    expect(compareOutput("7", "7\n").ignored).toEqual(["Your output ends with a newline; the expected output doesn't."]);
  });

  it("fails on any other difference, naming whitespace-only, blank-line and letter-case differences", () => {
    expect(compareOutput("7\n", "8\n")).toMatchObject({ pass: false, hints: [] });
    expect(compareOutput("a b\n", "a  b\n").hints).toEqual(["Line 1 differs only in spaces or tabs inside the line or at its start."]);
    expect(compareOutput("  7\n", "7\n").hints).toEqual(["Line 1 differs only in spaces or tabs inside the line or at its start."]);
    expect(compareOutput("Hello\n", "hello\n").hints).toEqual(["Line 1 differs only in upper and lower case."]);
    expect(compareOutput("a\nb\n", "a\n\nb\n\n").hints).toEqual(["Only blank lines differ: your output has 2 more."]);
    expect(compareOutput("a\n\n\nb\n", "a\nb\n").hints).toEqual(["Only blank lines differ: your output has 2 fewer."]);
    expect(compareOutput("x\n", "x\n\n")).toMatchObject({ pass: false, hints: ["Only blank lines differ: your output has 1 more."] });
  });

  it("names at most three lines in a hint and counts the rest", () => {
    const hints = compareOutput("a b\nc d\ne f\ng h\nend\n", "a  b\nc  d\ne  f\ng  h\nend\n").hints;
    expect(hints).toEqual(["Lines 1, 2, 3 and 1 more differ only in spaces or tabs inside the line or at its start."]);
  });

  it("compares untrusted output as text: markup stays characters", () => {
    const markup = '<img src=x onerror="alert(1)">';
    expect(compareOutput(`${markup}\n`, `${markup}\n`).pass).toBe(true);
    expect(compareOutput(`${markup}\n`, "x\n").pass).toBe(false);
  });
});

describe("the line diff", () => {
  it("keeps matching lines and shows what was expected before what the program printed", () => {
    const { rows, lined } = diffLines(["a", "b", "c"], ["a", "x", "c"]);
    expect(lined).toBe(false);
    expect(kinds(rows)).toEqual([" a", "-b", "+x", " c"]);
    expect(rows.map((r) => r.line)).toEqual([1, 2, 2, 3]);
  });

  it("finds lines added and missing anywhere", () => {
    expect(kinds(diffLines(["1", "2", "3", "4"], ["1", "3", "4", "5"]).rows)).toEqual([" 1", "-2", " 3", " 4", "+5"]);
    expect(kinds(diffLines([], ["only"]).rows)).toEqual(["+only"]);
    expect(kinds(diffLines(["only"], []).rows)).toEqual(["-only"]);
    expect(kinds(diffLines(["a", "b"], ["b", "a"]).rows)).toEqual(["-a", " b", "+a"]);
  });

  it("stays exact and quick on long outputs that share their start and end", () => {
    const a = Array.from({ length: 20_000 }, (_, i) => `line ${i}`);
    const b = [...a];
    b[10_000] = "changed";
    const started = performance.now();
    const { rows, lined } = diffLines(a, b);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(lined).toBe(false);
    expect(rows.filter((r) => r.kind !== "same").map((r) => `${r.kind} ${r.line} ${r.text}`)).toEqual(["expected 10001 line 10000", "actual 10001 changed"]);
  });

  it("past the size cap lines the outputs up by line number instead, and says so", () => {
    const a = Array.from({ length: 1500 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 1500 }, (_, i) => (i === 3 ? "a3" : `b${i}`));
    expect(1500 * 1500).toBeGreaterThan(MAX_DIFF_CELLS);
    const { rows, lined } = diffLines(a, b);
    expect(lined).toBe(true);
    expect(kinds(rows.slice(0, 5))).toEqual(["-a0", "+b0", "-a1", "+b1", "-a2"]);
    expect(rows.find((r) => r.kind === "same")).toMatchObject({ text: "a3", line: 4 });
    expect(kinds(diffLines(["x", "y", "z"], ["x"], 1).rows)).toEqual([" x", "-y", "-z"]);
  });

  it("shows two matching lines around each change, folds the rest, and caps the rows shown", () => {
    const a = Array.from({ length: 30 }, (_, i) => `${i}`);
    const b = [...a];
    b[15] = "x";
    const view = diffView(diffLines(a, b).rows);
    expect(view.items.map((it) => (it.kind === "gap" ? `(${it.count})` : `${it.kind[0]}${it.text}`))).toEqual(["(13)", "s13", "s14", "e15", "ax", "s16", "s17", "(12)"]);
    expect(view.more).toBe(0);
    const many = diffView(diffLines(a, a.map((l) => `${l}!`)).rows, 2, 10);
    expect(many.items).toHaveLength(10);
    expect(many.more).toBe(50);
  });
});
