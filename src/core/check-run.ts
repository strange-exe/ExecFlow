// A practice check's verdict from one run of the program (checks.ts), what ends a whole batch at
// once (said once, never once per case), and the totals in words.
import { compareOutput, type Comparison } from "./check-compare";
import { nameOf } from "./paths";
import type { RunResult, ToolDiagnostic } from "./types";

export type Outcome = "passed" | "failed" | "timeout" | "runtime-error" | "not-run";

export const OUTCOME_WORD: Readonly<Record<Outcome, string>> = {
  passed: "Passed",
  failed: "Failed",
  timeout: "Timed out",
  "runtime-error": "Runtime error",
  "not-run": "Not run",
};

export interface Verdict {
  outcome: Outcome;
  /** The output against the expected output (null when the program didn't run to an end). */
  comparison: Comparison | null;
  /** One plain sentence when the outcome needs one ("It exited with code 3."), else "". */
  reason: string;
}

/** "ZeroDivisionError: division by zero (sum.py, line 3)." from a run's first error. */
function errorWords(d: ToolDiagnostic): string {
  const message = d.message.split("\n")[0].trim().replace(/\.$/, "");
  return d.path ? `${message} (${nameOf(d.path)}, line ${d.line}).` : `${message}.`;
}

/** The verdict for one case: `stdout` is what the program printed there, `expected` the case's output. */
export function judge(result: RunResult, stdout: string, expected: string): Verdict {
  switch (result.status) {
    case "ok": {
      const comparison = compareOutput(expected, stdout);
      return { outcome: comparison.pass ? "passed" : "failed", comparison, reason: "" };
    }
    case "output-limit":
      return { outcome: "failed", comparison: compareOutput(expected, stdout), reason: "It printed more than the output limit and was stopped." };
    case "timeout":
      return { outcome: "timeout", comparison: null, reason: result.message ?? "It ran past the time limit and was stopped." };
    case "error":
    case "crashed": {
      const first = result.diagnostics.find((d) => d.severity === "error" && d.source !== "hint");
      const reason = result.status === "crashed" && result.message
        ? result.message
        : first && result.status === "error" && first.source === "python"
          ? errorWords(first)
          : result.exitCode !== null
            ? `It exited with code ${result.exitCode}.`
            : (result.message ?? "It stopped with an error.");
      return { outcome: "runtime-error", comparison: compareOutput(expected, stdout), reason };
    }
    default:
      return { outcome: "not-run", comparison: null, reason: result.status === "stopped" ? "Stopped." : "" };
  }
}

/** Python errors that mean the code itself can't be read: every case would fail the same way. */
const UNREADABLE = new Set(["SyntaxError", "IndentationError", "TabError"]);

/**
 * Why no case can run, from the batch's first result: a failed build, a runtime that couldn't
 * start, or a syntax error in a workspace file. Null when the cases can go on.
 */
export function batchFailure(result: RunResult): string | null {
  if (result.status === "build-failed") return result.message ?? "The program didn't build.";
  if (result.status === "unavailable") return result.message ?? "The program couldn't start.";
  if (result.status !== "error") return null;
  const syntax = result.diagnostics.find((d) => d.severity === "error" && d.source === "python" && d.path && d.code && UNREADABLE.has(d.code));
  return syntax ? `${errorWords(syntax)} Fix it, then run the checks again.` : null;
}

/** "All 3 passed.", or "1 of 6 passed: 1 failed, 1 timed out, 2 runtime errors, 1 not run." */
export function totalsWords(outcomes: readonly Outcome[]): string {
  const n = outcomes.length;
  if (n === 0) return "No cases.";
  const count = (o: Outcome) => outcomes.filter((x) => x === o).length;
  const passed = count("passed");
  if (passed === n) return n === 1 ? "The case passed." : `All ${n} passed.`;
  const parts = [
    [count("failed"), "failed", "failed"],
    [count("timeout"), "timed out", "timed out"],
    [count("runtime-error"), "runtime error", "runtime errors"],
    [count("not-run"), "not run", "not run"],
  ] as const;
  const rest = parts.filter(([k]) => k > 0).map(([k, one, many]) => `${k} ${k === 1 ? one : many}`);
  return `${passed} of ${n} passed: ${rest.join(", ")}.`;
}
