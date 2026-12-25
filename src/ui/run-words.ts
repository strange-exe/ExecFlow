// Words and choices about a run that the Output view and the workbench share, kept free of the DOM
// so they are unit-tested: the run header's phase words, the run's stages and where it ended, and
// the program to offer when the file that ran has no main().
import { splitExtension, nameOf } from "../core/paths";
import type { LanguageId, RunPhase, RunResult, RunStatus, WsPath } from "../core/types";
import { formatMs } from "../core/format";

/** "util.c was left out because it has errors." (C/C++: files the program doesn't include). */
export function leftOutWords(paths: readonly WsPath[]): string {
  const names = paths.map(nameOf);
  const list = names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${list} ${names.length === 1 ? "was" : "were"} left out because ${names.length === 1 ? "it has" : "they have"} errors.`;
}

const mb = (bytes: number) => (bytes / 1e6).toFixed(1);

/**
 * The run header's words for a phase. Python's first start says it downloads once, about how much,
 * and how far it got (B9, 2026-10-24): "Downloading Python (one time, about 12 MB): 3.4 of 12.3 MB".
 */
export function phaseLabel(phase: RunPhase, detail: string | undefined, lang: LanguageId, progress?: { loaded: number; total: number }): string {
  switch (phase) {
    case "downloading":
      if (progress && detail === "Python") {
        const { loaded, total } = progress;
        return total > 0
          ? `Downloading Python (one time, about ${Math.round(total / 1e6)} MB): ${mb(Math.min(loaded, total))} of ${mb(total)} MB`
          : `Downloading Python (one time): ${mb(loaded)} MB so far`;
      }
      return detail ? `Downloading ${detail}` : lang === "python" ? "Downloading Python" : "Downloading the C/C++ compiler";
    case "booting":
      return lang === "python" ? "Starting Python" : "Starting the C/C++ compiler";
    case "compiling":
      return detail ? `Compiling ${detail}` : "Compiling";
    case "linking":
      return "Linking";
    case "running":
      return "Running";
  }
}

/** Where a run ended, when no exit code or error count says it better. */
const END_WORD: Record<RunStatus, string> = {
  ok: "Finished",
  error: "Runtime error",
  "build-failed": "Build failed",
  timeout: "Time limit reached",
  "output-limit": "Output limit reached",
  stopped: "Stopped",
  crashed: "Crashed",
  unavailable: "Couldn't start",
};

/**
 * The run as a compiler's stages, read left to right (C2): "Compiled 480 ms", "Ran 4 ms", then
 * where it ended, "Exit 0". A failed build names the stage that failed and its error count
 * ("Compile errors (2)", "Link error": only the linker's errors), and shows no time. A program's own
 * exit code is the result (compiled or Python's sys.exit); a stopped run never shows the 130 of the
 * interrupt (B13).
 */
export function runStages(r: Pick<RunResult, "status" | "exitCode" | "ms" | "diagnostics">): { done: string[]; end: string } {
  if (r.status === "build-failed") {
    const errors = r.diagnostics.filter((d) => d.severity === "error");
    if (errors.length === 0) return { done: [], end: END_WORD["build-failed"] };
    const stage = errors.every((d) => d.source === "wasm-ld") ? "Link error" : "Compile error";
    return { done: [], end: errors.length > 1 ? `${stage}s (${errors.length})` : stage };
  }
  const done: string[] = [];
  if (r.ms.build !== undefined) done.push(`Compiled ${formatMs(r.ms.build)}`);
  if (r.ms.run !== undefined) done.push(`Ran ${formatMs(r.ms.run)}`);
  const code = r.exitCode;
  if (code !== null && (r.status === "ok" || r.status === "error")) return { done, end: `Exit ${code}` };
  if (code !== null && r.status === "crashed") return { done, end: `Crashed (exit ${code})` };
  return { done, end: END_WORD[r.status] };
}

/**
 * A C or C++ file without main() was run (the linker's "undefined symbol: main") while its folder
 * has a program that does have one (the runner skipped it as a separate program): the one to offer,
 * "This file has no main(). Run lab1/main.c?" (B13). A file called main wins; otherwise only a
 * single candidate is offered, since with several the student's intent isn't known.
 */
export function mainToOffer(r: Pick<RunResult, "status" | "diagnostics" | "skipped">): WsPath | null {
  if (r.status !== "build-failed" || !r.skipped?.length) return null;
  if (!r.diagnostics.some((d) => d.source === "wasm-ld" && /^undefined symbol: main\b/.test(d.message))) return null;
  return r.skipped.find((p) => splitExtension(nameOf(p)).stem === "main") ?? (r.skipped.length === 1 ? r.skipped[0] : null);
}
