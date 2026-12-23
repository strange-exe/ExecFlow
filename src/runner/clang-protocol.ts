// Messages for the C/C++ toolchain (adapted from Pocket Run, same author, MIT): a long-lived
// compiler worker (clang + lld, warm across runs, with an object cache) and a disposable runner
// worker that executes one compiled program.

import type { BuildOptions, ToolDiagnostic, WorkspaceFile, WsPath } from "../core/types";
import type { StepsValues } from "./cpp-steps-values";
import type { BuildUnit, CLang } from "./program";

export type { BuildUnit, CLang };

/** The most memory a C or C++ program may use: the linker's --max-memory, and the limit the run header names. */
export const PROGRAM_MEMORY_BYTES = 256 * 1024 * 1024;

export type ToCompiler =
  | { type: "check" }
  | { type: "download" }
  | { type: "boot" }
  | {
      type: "build";
      id: number;
      /** The program's folder; its memfs mount is the -iquote directory. */
      root: WsPath;
      /** Sources and headers the compiler can see (LF text, as the editor shows them). */
      files: WorkspaceFile[];
      /** Compiled in this order (entry first). */
      units: BuildUnit[];
      options: BuildOptions;
      /**
       * "Run with steps" (never set for a normal Run): the entry unit (units[0]) is compiled from
       * its rewrite (cpp-steps-rewrite.ts), uncached; the other units as for Run. The build's
       * diagnostics are not shown: the plain build before it gave the user's.
       */
      steps?: true;
      /**
       * With steps, the variables' values too (never set otherwise): the rewrite registers scalar
       * variables with the host, and the build sends the table that says which are in scope where.
       */
      values?: true;
    };

/** What the page needs of a build with steps: the rewritten file's functions and its line count. */
export interface BuiltSteps {
  codes: { name: string; line: number; untraced?: boolean }[];
  lines: number;
  /** A build with values: the rewrite's table of variables (cpp-steps-values.ts). */
  values?: StepsValues;
}

export type UnitState = "cached" | "ok" | "failed";

export type FromCompiler =
  | { type: "pack"; installed: boolean }
  | { type: "progress"; loaded: number; total: number }
  | { type: "download-failed"; error: string }
  | { type: "ready"; ms: number }
  | { type: "boot-failed"; error: string }
  /** A build step starts: each one gets its own time limit on the page. */
  | { type: "step"; id: number; step: "compile" | "pch" | "link"; path?: WsPath }
  | { type: "unit"; id: number; path: WsPath; state: UnitState; ms: number; diagnostics: ToolDiagnostic[] }
  | {
      type: "built";
      id: number;
      ok: boolean;
      stage: "compile" | "link";
      /** The linked program (transferred). */
      wasm?: Uint8Array;
      /** Compile warnings and errors of every unit, plus link errors, deduplicated. */
      diagnostics: ToolDiagnostic[];
      compileMs: number;
      linkMs: number;
      compiled: number;
      reused: number;
      /** Set when clang or wasm-ld itself crashed. */
      internalError?: string;
      /** The compiler's memory grew past its budget (or it crashed): the page replaces it. */
      recycle: boolean;
      /** A build with steps that worked: what the trace host and the page need. */
      steps?: BuiltSteps;
      /** A build with steps that didn't: why (for a bug report; the program runs plain). */
      stepsError?: string;
    };

export type ToProgram = {
  type: "run";
  wasm: Uint8Array;
  stdin: string;
  /** Bytes of output kept (the page also counts characters). */
  outputCap: number;
  /** Live input channel (see input-channel.ts); null when the page isn't cross-origin isolated. */
  input: SharedArrayBuffer | null;
  /** Output not posted yet, read by the page before it terminates the worker (cpp-output-tail.ts). */
  tail: SharedArrayBuffer | null;
  args: string[];
  /** The program folder's files, paths relative to that folder. */
  files: { path: string; text: string }[];
  /**
   * A run with steps (cpp-steps-trace.ts): the trace host's limits, and the buffer it writes the
   * events into (shared, so the page reads it even after terminate(); null without cross-origin
   * isolation: the worker then sends its own buffer back with "done").
   */
  steps?: {
    buffer: SharedArrayBuffer | null;
    codes: number;
    untraced: number[];
    lines: number;
    /** A run with values: the records' buffer (shared, or null as for `buffer`) and the table. */
    values?: { buffer: SharedArrayBuffer | null; map: StepsValues };
  };
};

export type FromProgram =
  /** The worker loaded and got the program (its run time starts now). */
  | { type: "started" }
  | { type: "out"; stream: "stdout" | "stderr"; text: string }
  | { type: "input-request" }
  | {
      type: "done";
      exitCode: number;
      /** Set when the program trapped (stack overflow, bad memory access, abort...). */
      crash?: string;
      truncated: boolean;
      /** Run time, excluding time spent waiting for the user's input. */
      ms: number;
      /** The program's memory at exit, in bytes: its peak, as WebAssembly memory never shrinks. */
      memoryBytes?: number;
      /** Files the program created or changed (relative to its folder), at most 21 of at most 1 MiB. */
      written: { path: string; bytes: Uint8Array }[];
      /** A run with steps without a shared buffer: the trace host's own buffer (transferred). */
      steps?: ArrayBuffer;
      /** A run with values without a shared buffer: the host's own records buffer (transferred). */
      values?: ArrayBuffer;
    };
