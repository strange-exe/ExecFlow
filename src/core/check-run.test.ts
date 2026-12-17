// A practice check's verdict from one run (check-run.ts), what stops a whole batch once, and the totals.
import { describe, expect, it } from "vitest";
import type { RunResult, ToolDiagnostic } from "./types";
import { batchFailure, judge, OUTCOME_WORD, totalsWords } from "./check-run";

const result = (over: Partial<RunResult> = {}): RunResult => ({ status: "ok", exitCode: 0, diagnostics: [], ms: {}, ...over });
const diag = (over: Partial<ToolDiagnostic>): ToolDiagnostic => ({ path: "sum.py", line: 3, unit: "utf16", base: 0, severity: "error", message: "x", source: "python", ...over });

describe("a case's verdict", () => {
  it("passes or fails a finished run on its output, by the comparison rule", () => {
    expect(judge(result(), "7 \n", "7\n")).toMatchObject({ outcome: "passed", reason: "" });
    const failed = judge(result(), "8\n", "7\n");
    expect(failed.outcome).toBe("failed");
    expect(failed.comparison?.pass).toBe(false);
  });

  it("names a time limit, an error exit, an exception and a crash in words", () => {
    expect(judge(result({ status: "timeout", exitCode: null, message: "The program ran for longer than 5 s and was stopped." }), "", "7\n")).toMatchObject({ outcome: "timeout", reason: "The program ran for longer than 5 s and was stopped." });
    expect(judge(result({ status: "error", exitCode: 3 }), "7\n", "7\n")).toMatchObject({ outcome: "runtime-error", reason: "It exited with code 3." });
    expect(judge(result({ status: "error", exitCode: 1, diagnostics: [diag({ code: "ZeroDivisionError", message: "ZeroDivisionError: division by zero\n  more" })] }), "", "7\n")).toMatchObject({
      outcome: "runtime-error",
      reason: "ZeroDivisionError: division by zero (sum.py, line 3).",
    });
    expect(judge(result({ status: "crashed", exitCode: null, message: "The program divided a whole number by zero." }), "", "7\n")).toMatchObject({ outcome: "runtime-error", reason: "The program divided a whole number by zero." });
  });

  it("fails a run stopped at the output limit, and calls a stopped run not run", () => {
    expect(judge(result({ status: "output-limit", exitCode: null }), "y\n".repeat(9), "y\n")).toMatchObject({ outcome: "failed", reason: "It printed more than the output limit and was stopped." });
    expect(judge(result({ status: "stopped", exitCode: null }), "", "7\n")).toMatchObject({ outcome: "not-run", comparison: null });
  });

  it("has a word for every verdict", () => {
    expect(OUTCOME_WORD).toEqual({ passed: "Passed", failed: "Failed", timeout: "Timed out", "runtime-error": "Runtime error", "not-run": "Not run" });
  });
});

describe("what stops a batch, said once", () => {
  it("is a failed build, a runtime that couldn't start, or a syntax error in the program's own files", () => {
    expect(batchFailure(result({ status: "build-failed", exitCode: null, message: "The program didn't compile: 1 error in sum.c." }))).toBe("The program didn't compile: 1 error in sum.c.");
    expect(batchFailure(result({ status: "build-failed", exitCode: null }))).toBe("The program didn't build.");
    expect(batchFailure(result({ status: "unavailable", exitCode: null, message: "Download the C/C++ compiler first (a one-time download)." }))).toBe("Download the C/C++ compiler first (a one-time download).");
    const syntax = result({ status: "error", exitCode: 1, diagnostics: [diag({ code: "SyntaxError", message: "SyntaxError: invalid syntax" })] });
    expect(batchFailure(syntax)).toBe("SyntaxError: invalid syntax (sum.py, line 3). Fix it, then run the checks again.");
    expect(batchFailure(result({ status: "error", exitCode: 1, diagnostics: [diag({ code: "IndentationError", message: "IndentationError: unexpected indent" })] }))).toMatch(/^IndentationError/);
  });

  it("is not a runtime error, or a syntax error raised at run time with no file of the workspace", () => {
    expect(batchFailure(result({ status: "error", exitCode: 1, diagnostics: [diag({ code: "ValueError" })] }))).toBeNull();
    expect(batchFailure(result({ status: "error", exitCode: 1, diagnostics: [diag({ code: "SyntaxError", path: null })] }))).toBeNull();
    expect(batchFailure(result())).toBeNull();
    expect(batchFailure(result({ status: "timeout", exitCode: null }))).toBeNull();
  });
});

describe("the totals", () => {
  it("say how many passed, then each other verdict", () => {
    expect(totalsWords([])).toBe("No cases.");
    expect(totalsWords(["passed"])).toBe("The case passed.");
    expect(totalsWords(["passed", "passed", "passed"])).toBe("All 3 passed.");
    expect(totalsWords(["passed", "failed", "timeout", "runtime-error", "runtime-error", "not-run"])).toBe("1 of 6 passed: 1 failed, 1 timed out, 2 runtime errors, 1 not run.");
    expect(totalsWords(["failed"])).toBe("0 of 1 passed: 1 failed.");
  });
});
