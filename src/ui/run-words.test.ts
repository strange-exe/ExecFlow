import { describe, expect, it } from "vitest";
import type { RunResult, ToolDiagnostic } from "../core/types";
import { mainToOffer, phaseLabel, runStages } from "./run-words";

describe("phaseLabel", () => {
  it("names each phase as before", () => {
    expect(phaseLabel("booting", undefined, "python")).toBe("Starting Python");
    expect(phaseLabel("booting", undefined, "c")).toBe("Starting the C/C++ compiler");
    expect(phaseLabel("downloading", "numpy", "python")).toBe("Downloading numpy");
    expect(phaseLabel("downloading", undefined, "cpp")).toBe("Downloading the C/C++ compiler");
    expect(phaseLabel("compiling", "main.c", "c")).toBe("Compiling main.c");
    expect(phaseLabel("linking", undefined, "c")).toBe("Linking");
    expect(phaseLabel("running", undefined, "python")).toBe("Running");
  });

  it("says the first Python start downloads it once, how big it is and how far it got (B9)", () => {
    expect(phaseLabel("downloading", "Python", "python", { loaded: 3_400_000, total: 12_264_000 })).toBe("Downloading Python (one time, about 12 MB): 3.4 of 12.3 MB");
    expect(phaseLabel("downloading", "Python", "python", { loaded: 0, total: 12_264_000 })).toBe("Downloading Python (one time, about 12 MB): 0.0 of 12.3 MB");
    // Never more than the whole.
    expect(phaseLabel("downloading", "Python", "python", { loaded: 13_000_000, total: 12_264_000 })).toBe("Downloading Python (one time, about 12 MB): 12.3 of 12.3 MB");
    // A build that doesn't know the size says what has arrived.
    expect(phaseLabel("downloading", "Python", "python", { loaded: 5_120_000, total: 0 })).toBe("Downloading Python (one time): 5.1 MB so far");
  });
});

describe("runStages (C2)", () => {
  const diag = (source: ToolDiagnostic["source"], severity: ToolDiagnostic["severity"] = "error"): ToolDiagnostic =>
    ({ path: "main.c", line: 3, unit: "utf8-byte", base: 1, severity, message: "x", source });
  const r = (extra: Partial<RunResult>): RunResult => ({ status: "ok", exitCode: 0, diagnostics: [], ms: {}, ...extra });

  it("a compiled program reads as its stages: compiled, ran, and its exit code", () => {
    expect(runStages(r({ ms: { build: 480, run: 4 } }))).toEqual({ done: ["Compiled 480 ms", "Ran 4 ms"], end: "Exit 0" });
    expect(runStages(r({ ms: { build: 1250, run: 3 } })).done[0]).toBe("Compiled 1.3 s");
  });

  it("a Python run has no compile stage", () => {
    expect(runStages(r({ ms: { run: 41 } }))).toEqual({ done: ["Ran 41 ms"], end: "Exit 0" });
  });

  it("a non-zero exit code is the result, compiled or Python's sys.exit", () => {
    expect(runStages(r({ status: "error", exitCode: 1, ms: { build: 300, run: 2 } })).end).toBe("Exit 1");
    expect(runStages(r({ status: "error", exitCode: 2, ms: { run: 9 } })).end).toBe("Exit 2");
  });

  it("an error with no exit code (a Python exception) is a runtime error", () => {
    expect(runStages(r({ status: "error", exitCode: null, ms: { run: 9 } }))).toEqual({ done: ["Ran 9 ms"], end: "Runtime error" });
  });

  it("a crash keeps its code; ok without a code says Finished", () => {
    expect(runStages(r({ status: "crashed", exitCode: 134, ms: { build: 200, run: 1 } })).end).toBe("Crashed (exit 134)");
    expect(runStages(r({ status: "crashed", exitCode: null })).end).toBe("Crashed");
    expect(runStages(r({ exitCode: null, ms: { run: 5 } })).end).toBe("Finished");
  });

  it("a stopped run never shows the 130 of the interrupt", () => {
    expect(runStages(r({ status: "stopped", exitCode: 130, ms: { build: 200, run: 900 } }))).toEqual({ done: ["Compiled 200 ms", "Ran 900 ms"], end: "Stopped" });
    expect(runStages(r({ status: "timeout", exitCode: 130 })).end).toBe("Time limit reached");
    expect(runStages(r({ status: "output-limit", exitCode: 130 })).end).toBe("Output limit reached");
    expect(runStages(r({ status: "unavailable", exitCode: null })).end).toBe("Couldn't start");
  });

  it("a failed build names the stage that failed and how many errors, warnings not counted", () => {
    const failed = (diagnostics: ToolDiagnostic[]) => runStages(r({ status: "build-failed", exitCode: null, diagnostics, ms: { build: 225 } }));
    expect(failed([diag("clang")])).toEqual({ done: [], end: "Compile error" });
    expect(failed([diag("clang"), diag("clang"), diag("clang", "warning")]).end).toBe("Compile errors (2)");
    expect(failed([diag("wasm-ld")]).end).toBe("Link error");
    expect(failed([diag("wasm-ld"), diag("wasm-ld")]).end).toBe("Link errors (2)");
    // One compiler error among linker ones: it is the compile that failed.
    expect(failed([diag("clang"), diag("wasm-ld")]).end).toBe("Compile errors (2)");
    // No error to name: the general words.
    expect(failed([]).end).toBe("Build failed");
  });
});

describe("mainToOffer (B13)", () => {
  const noMain: ToolDiagnostic = { path: null, line: 1, unit: "utf16", base: 0, severity: "error", message: "undefined symbol: main", source: "wasm-ld" };
  const result = (extra: Partial<RunResult>): RunResult => ({ status: "build-failed", exitCode: null, diagnostics: [noMain], ms: {}, ...extra });

  it("offers the program's main.c when the file run has no main()", () => {
    expect(mainToOffer(result({ skipped: ["lab1/main.c"] }))).toBe("lab1/main.c");
    expect(mainToOffer(result({ skipped: ["lab1/hello.c", "lab1/main.cpp"] }))).toBe("lab1/main.cpp");
    expect(mainToOffer(result({ skipped: ["lab1/hello.c"] }))).toBe("lab1/hello.c");
  });

  it("offers nothing when it can't tell which program is meant, or main isn't what is missing", () => {
    expect(mainToOffer(result({ skipped: ["a.c", "b.c"] })), "two programs, neither called main").toBeNull();
    expect(mainToOffer(result({ skipped: [] }))).toBeNull();
    expect(mainToOffer(result({}))).toBeNull();
    expect(mainToOffer(result({ skipped: ["main.c"], diagnostics: [{ ...noMain, message: "undefined symbol: square" }] }))).toBeNull();
    expect(mainToOffer(result({ status: "ok", skipped: ["main.c"] }))).toBeNull();
    // A clang error that merely mentions main is not the linker's missing main.
    expect(mainToOffer(result({ skipped: ["main.c"], diagnostics: [{ ...noMain, source: "clang" }] }))).toBeNull();
  });
});
