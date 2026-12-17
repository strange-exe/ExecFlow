// The practice checks' sidecar file (checks.ts): its name beside the program, its strict reading,
// and a written file that reads back to the same cases.
import { describe, expect, it } from "vitest";
import { checkText } from "./safety";
import { MAX_ARGS_CHARS } from "../runner/run-args";
import {
  casesPathFor,
  MAX_CASE_NAME,
  MAX_CASE_TEXT,
  MAX_CASES,
  MAX_CASES_FILE_BYTES,
  nextCaseName,
  parseCases,
  serializeCases,
  sourceOfCases,
  type CheckCase,
} from "./checks";

const cp = (...points: number[]) => String.fromCodePoint(...points);
const one = (over: Partial<CheckCase> = {}): CheckCase => ({ name: "Two numbers", input: "3\n4\n", args: "", expected: "7\n", ...over });
const file = (cases: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ version: 1, cases, ...extra });
const reason = (text: string) => {
  const parsed = parseCases(text, "sum.py.cases.json");
  if (parsed.ok) throw new Error("expected the file to be refused");
  return parsed.reason;
};

describe("the cases file's name", () => {
  it("is the program file's own name with .cases.json after it, and leads back to it", () => {
    expect(casesPathFor("lab/sum.py")).toBe("lab/sum.py.cases.json");
    expect(sourceOfCases("lab/sum.py.cases.json")).toBe("lab/sum.py");
    expect(sourceOfCases("sum.c.cases.json")).toBe("sum.c");
    expect(sourceOfCases("lab/sum.py")).toBeNull();
    expect(sourceOfCases(".cases.json")).toBeNull();
    expect(sourceOfCases("lab/.cases.json")).toBeNull();
  });
});

describe("reading a cases file", () => {
  it("reads every case, fills a left-out input and arguments with nothing, and ignores fields it doesn't know", () => {
    const parsed = parseCases(file([{ name: " Two numbers ", input: "3\n4\n", expected: "7\n", note: "mine" }, { name: "Args", args: '"a b" c', expected: "" }], { author: "me" }));
    expect(parsed).toEqual({
      ok: true,
      cases: [
        { name: "Two numbers", input: "3\n4\n", args: "", expected: "7\n" },
        { name: "Args", input: "", args: '"a b" c', expected: "" },
      ],
    });
  });

  it("refuses what isn't a version 1 cases file, in plain words", () => {
    expect(reason("{ not json")).toBe("sum.py.cases.json isn't valid JSON, so its cases can't be read.");
    expect(reason("[1, 2]")).toMatch(/should hold an object/);
    expect(reason(JSON.stringify({ cases: [] }))).toMatch(/has no "version": 1/);
    expect(reason(JSON.stringify({ version: "1", cases: [] }))).toMatch(/has no "version": 1/);
    expect(reason(JSON.stringify({ version: 2, cases: [] }))).toMatch(/made by a newer ExecFlow \(version 2\)/);
    expect(reason(JSON.stringify({ version: 1 }))).toMatch(/has no "cases" list/);
    expect(reason(JSON.stringify({ version: 1, cases: {} }))).toMatch(/has no "cases" list/);
  });

  it("refuses a file over the size cap or with too many cases", () => {
    const big = file([one({ expected: "x".repeat(MAX_CASES_FILE_BYTES) })]);
    expect(reason(big)).toMatch(/KB; the limit is 512 KB\.$/);
    expect(reason(file(Array.from({ length: MAX_CASES + 1 }, (_, i) => one({ name: `C${i}` }))))).toBe(`sum.py.cases.json has ${MAX_CASES + 1} cases; the limit is ${MAX_CASES}.`);
    expect(parseCases(file(Array.from({ length: MAX_CASES }, (_, i) => one({ name: `C${i}` })))).ok).toBe(true);
  });

  it("names the case that is wrong: not an object, a missing or non-text field, an empty or long name, long texts, arguments that can't split", () => {
    expect(reason(file([one(), 7]))).toBe("Case 2 in sum.py.cases.json isn't an object.");
    expect(reason(file([{ name: "x" }]))).toBe('Case 1 in sum.py.cases.json needs "expected" as text.');
    expect(reason(file([{ name: "x", expected: "", input: 3 }]))).toBe('Case 1 in sum.py.cases.json needs "input" as text.');
    expect(reason(file([{ expected: "" }]))).toBe('Case 1 in sum.py.cases.json needs "name" as text.');
    expect(reason(file([one({ name: "   " })]))).toBe("Case 1 has no name.");
    expect(reason(file([one({ name: "n".repeat(MAX_CASE_NAME + 1) })]))).toMatch(/^Case 1's name is longer than 80 characters\.$/);
    expect(parseCases(file([one({ name: "n".repeat(MAX_CASE_NAME) })])).ok).toBe(true);
    expect(reason(file([one({ input: "i".repeat(MAX_CASE_TEXT + 1) })]))).toMatch(/^Case 1's input is longer than/);
    expect(reason(file([one({ expected: "e".repeat(MAX_CASE_TEXT + 1) })]))).toMatch(/^Case 1's expected output is longer than/);
    expect(reason(file([one({ args: "a".repeat(MAX_ARGS_CHARS + 1) })]))).toMatch(/^Case 1's arguments are longer than/);
    expect(reason(file([one(), one({ args: '"open' })]))).toMatch(/^Case 2's arguments can't be split: The quote mark/);
  });

  it("keeps markup and script in the text as plain text: nothing in the file is interpreted", () => {
    const markup = '<img src=x onerror="alert(1)">';
    const parsed = parseCases(file([one({ name: markup, expected: `${markup}\n` })]));
    expect(parsed).toEqual({ ok: true, cases: [one({ name: markup, expected: `${markup}\n` })] });
  });
});

describe("writing a cases file", () => {
  it("writes indented JSON ending in a newline that reads back to the same cases", () => {
    const cases = [one(), one({ name: "Args", args: '"two words" x', input: "", expected: `h${cp(0xe9)}llo ${cp(0x65e5, 0x672c)}\n` })];
    const text = serializeCases(cases);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).toContain('\n  "cases": [\n');
    expect(text).toContain(`h${cp(0xe9)}llo`); // readable as written, not escaped
    expect(parseCases(text)).toEqual({ ok: true, cases });
  });

  it("escapes direction, invisible and control characters, so the file is one the workspace accepts", () => {
    const tricky = `a${cp(0x202e)}b${cp(0x200b)}c${cp(0x2028)}d${cp(0x7)}e${cp(0xe0041)}f\r\n`;
    const text = serializeCases([one({ expected: tricky, name: `n${cp(0x202e)}x` })]);
    expect(checkText(text).ok).toBe(true);
    expect(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text.replace(/\n/g, ""))).toBe(false);
    const parsed = parseCases(text);
    expect(parsed.ok && parsed.cases[0].expected).toBe(tricky);
  });

  it("names a new case after the ones there", () => {
    expect(nextCaseName([])).toBe("Case 1");
    expect(nextCaseName([one({ name: "Case 2" })])).toBe("Case 3");
    expect(nextCaseName([one({ name: "Case 2" }), one({ name: "x" })], "Run")).toBe("Run 3");
  });
});
