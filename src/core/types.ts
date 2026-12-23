// Contracts shared by the storage, sync, runner and editor modules. Each module owns its own
// internals; these types are the only shapes that cross module boundaries.

import type { Eol } from "./bytes";
import type { LanguageId } from "./languages";

export type { Eol, LanguageId };

/** Workspace-relative path in the canonical form produced by core/paths.ts normalizePath. */
export type WsPath = string;

export type EntryKind = "file" | "dir";

/** A file whose bytes can't be edited as text (binary, symlink, submodule, mixed line endings). */
export interface OpaqueBlob {
  sha: string;
  mode: string;
}

/** One entry of the workspace tree, without its content. */
export interface EntryMeta {
  path: WsPath;
  kind: EntryKind;
  /** Bytes of the file as it would be saved (line ending and BOM restored). */
  size: number;
  mtime: number;
  eol: Eol;
  bom: boolean;
  /** Git blob id of the bytes as saved; null while it is being recomputed. */
  localSha: string | null;
  /** Git blob id at the last sync; null when the path has never been synced. */
  baseSha: string | null;
  opaque?: OpaqueBlob;
}

/** A file as handed to a runner: LF text, exactly what the editor shows. */
export interface WorkspaceFile {
  path: WsPath;
  text: string;
}

// ---------------------------------------------------------------- diagnostics

/** How a tool counts columns. Converted to CodeMirror's UTF-16 offsets by editor/positions.ts. */
export type ColumnUnit = "utf8-byte" | "code-point" | "utf16";
export type DiagSeverity = "error" | "warning" | "info" | "hint";
export type DiagSource = "clang" | "wasm-ld" | "python" | "runtime" | "hint";

export interface ToolLocation {
  /** null for a problem with the program as a whole (e.g. no main function). */
  path: WsPath | null;
  /** 1-based. */
  line: number;
  col?: number;
  endLine?: number;
  endCol?: number;
  unit: ColumnUnit;
  /** Whether `col`/`endCol` count from 0 or from 1. Ends are exclusive. */
  base: 0 | 1;
}

export interface ToolDiagnostic extends ToolLocation {
  severity: DiagSeverity;
  message: string;
  source: DiagSource;
  /** Warning flag ("-Wunused-variable") or exception type ("ZeroDivisionError"). */
  code?: string;
  notes?: (ToolLocation & { message: string })[];
  fixes?: (ToolLocation & { insert: string })[];
  /** Python call stack, outermost first, workspace frames only. */
  stack?: ToolLocation[];
  /** Located by searching the source (linker errors), not reported by the tool. */
  heuristic?: boolean;
  /**
   * "call-site": not the tool's own report but a call that led to an error in another place
   * (ui/run-diagnostics.ts). The editor draws it as a dashed outline and a gutter arrow.
   */
  role?: "call-site";
}

// ---------------------------------------------------------------- runs

export interface RunLimits {
  /** Running time; time spent waiting for typed input doesn't count. */
  timeoutMs: number;
  /** Characters of program output kept before the run is stopped. */
  outputCap: number;
}

export interface BuildOptions {
  cStd: string;
  cxxStd: string;
  opt: "0" | "1" | "2";
  /** e.g. ["-Wall"] */
  warnings: string[];
}

export interface RunRequest {
  lang: LanguageId;
  /** The file the user pressed Run on. */
  entry: WsPath;
  /** Every file the program may need: sources, headers and data files. */
  files: WorkspaceFile[];
  /** Text given up front (the Input box); the program asks for more while it runs. */
  stdin: string;
  /** Command-line arguments after the program's name (sys.argv[1:], argv[1..]); none when absent. */
  args?: string[];
  limits: RunLimits;
  build?: BuildOptions;
  /**
   * C/C++ "Run with steps" (the owner's option 1, 2026-12-17: only on request): after the plain
   * build, an instrumented build is run instead, to record the lines it runs (RunResult.trace).
   * A normal Run never sets it, and is then built and run exactly as before.
   */
  steps?: boolean;
  /**
   * With `steps` only: the variables' values too (asked for on its own, off by default). Without
   * it a run with steps is built exactly as before values existed.
   */
  values?: boolean;
}

/** One run's own input when the same program runs several times (practice checks): RunRequest's stdin and args. */
export interface RunInput {
  stdin: string;
  args?: string[];
}

export type RunPhase = "downloading" | "booting" | "compiling" | "linking" | "running";

export type RunStatus =
  | "ok" // exited with code 0
  | "error" // exited non-zero, or an uncaught exception
  | "build-failed"
  | "timeout"
  | "output-limit"
  | "stopped"
  | "crashed" // trap, stack overflow, out of memory
  | "unavailable"; // runtime couldn't start or download

export interface RunHooks {
  onOutput(stream: "stdout" | "stderr", text: string): void;
  /** The program is blocked reading input beyond what was given up front. */
  onInputRequest(): void;
  /** `progress`: bytes of a download so far and in all (total 0: not known), for "downloading". */
  onPhase(phase: RunPhase, detail?: string, progress?: { loaded: number; total: number }): void;
}

export interface RunMemory {
  /** The most memory in use, in bytes. */
  peakBytes: number;
  /** The sandbox's cap: 256 MB for a C or C++ program, Python's heap limit for Python. */
  limitBytes: number;
  /** Python: the figure is the interpreter's, which the program shares and which outlives the run. */
  shared?: true;
}

export interface RunResult {
  status: RunStatus;
  exitCode: number | null;
  diagnostics: ToolDiagnostic[];
  /** One plain sentence for the output panel when the status alone doesn't explain it. */
  message?: string;
  /** C/C++ only: units left out because they define their own main(). */
  skipped?: WsPath[];
  /** C/C++ only: units left out because they have errors and the program doesn't include them. */
  leftOut?: WsPath[];
  /**
   * Text files the program created or changed (paths relative to the workspace root), so the UI can
   * save them to the workspace (never over a code file). Capped at 20 files, 1 MiB each.
   */
  written?: WorkspaceFile[];
  ms: { build?: number; run?: number };
  /** Memory the run used, when its worker reported a figure that can be true (core/run-memory.ts). */
  memory?: RunMemory;
  /**
   * The lines the run file's own code ran, for the flowchart's run trace: every Python run, and a
   * C/C++ run with steps (RunRequest.steps).
   */
  trace?: RunTrace;
  /**
   * C/C++ run with steps only: the steps couldn't be recorded, so the program ran without them.
   * Why, for a bug report (never shown as an error: it may refer to code the user didn't write).
   */
  stepsUnavailable?: string;
  /**
   * C/C++ run with steps and values only: the values couldn't be had, so it ran with steps alone
   * (or, if those failed too, plain, with stepsUnavailable). Why, for a bug report, as above.
   */
  valuesUnavailable?: string;
}

/**
 * The lines a run executed in the file that was run (not in modules it imported, nor a C/C++
 * program's other files), as the Python runner or a C/C++ run with steps records them: one (call,
 * line) pair per line event, in order. flowchart/trace.ts maps them onto a chart's connectors.
 */
export interface RunTrace {
  /**
   * Each code object of the file that ran: its qualified name ("<module>", "area", "Shape.area") and
   * first line; `untraced` for a generator or coroutine (it ran, but its lines weren't recorded).
   */
  codes: { name: string; line: number; untraced?: boolean }[];
  /** Per call (a frame of a traced code object, numbered from 0): the index of its code in `codes`. */
  calls: Int32Array;
  /**
   * Pairs of (call, line): a line event in that call; line -1 when the call returned, -2 when it
   * ended by an exception. A call with neither was still running when the trace stopped.
   */
  events: Int32Array;
  /** The trace stopped early (TRACE_STEPS lines): counts cover only the start of the run. */
  partial: boolean;
  /** The simple variables of each traced call as its events fired (absent in older traces). */
  values?: TraceValues;
}

/**
 * Variable values as short display texts (plain text from the user's program: shown only through
 * textContent), recorded as changes: at an event, a call's variable got a new text, or went away.
 */
export interface TraceValues {
  /** Variable names, by index. */
  names: string[];
  /** Display texts ("12", "'hi'", "[1, 2, 3]"), by index. */
  texts: string[];
  /**
   * Triples (event, name, text): at the event pair `event` of RunTrace.events (index / 2), the
   * variable `name` of that event's call has text `text`, or is gone when text is -1. In event order.
   */
  deltas: Int32Array;
  /** Values stopped at this event (the size budget ran out): later events' values are unknown. */
  cut: number | null;
}

// ---------------------------------------------------------------- sync

export interface RemoteMeta {
  provider: "github";
  owner: string;
  repo: string;
  branch: string;
  /** Commit the local workspace was last in step with; null before the first sync. */
  baseCommit: string | null;
  baseTree: string | null;
  refEtag: string | null;
  lastSyncAt: number | null;
  lastError: string | null;
  deviceName: string;
  /** How this computer connected: a pasted token, or "Sign in with GitHub" (missing: "pat"). */
  auth?: "pat" | "app";
  /** GitHub's id of the repository (sign-in only): a later sign-in narrows its token to it. */
  repoId?: number;
  /**
   * Whether the repository was private when last asked (connecting, or Share link's live check).
   * Missing in connections saved before it was recorded: unknown.
   */
  private?: boolean;
}

export interface LocalFileState {
  path: WsPath;
  /** Git blob id of the bytes as saved (never null here: the store computes missing ones first). */
  sha: string;
  eol: Eol;
  bom: boolean;
  opaque?: OpaqueBlob;
}

export interface BaseEntry {
  path: WsPath;
  sha: string;
  mode: string;
}

export interface SyncSnapshot {
  local: Map<WsPath, LocalFileState>;
  base: Map<WsPath, BaseEntry>;
  remote: RemoteMeta | null;
}

/**
 * Everything one sync writes, applied in ONE IndexedDB transaction. Each put/remove carries the
 * local sha the plan was made from (`expect`; "absent" = no file at that path locally; an empty
 * folder there gives way, since git can't hold one). If the file changed since the snapshot, that
 * path is left alone and reported in `skipped`, so the next sync treats it as a local change.
 * Nothing a user typed is ever overwritten.
 */
export interface SyncCommit {
  put: { path: WsPath; text: string; eol: Eol; bom: boolean; sha: string; expect: string | "absent" }[];
  remove: { path: WsPath; expect: string }[];
  /**
   * Repository files kept here as read-only pointers (binary, symlink, submodule, too large, mixed
   * line endings): no text, never edited or pushed. Same `expect` rule as put. A separate field, not
   * a flag on put, so a store that doesn't know it can never save one as an empty text file.
   */
  opaque?: OpaquePut[];
  /**
   * Replaces the base table, EXCEPT that a skipped path keeps its previous base entry (or stays out
   * of the table if it had none). Otherwise the next merge would take the new remote version as the
   * base and push the local edit over it.
   */
  base: BaseEntry[];
  remote: Partial<RemoteMeta>;
}

export interface OpaquePut {
  path: WsPath;
  sha: string;
  mode: string;
  /** Bytes in the repository, when known. */
  size?: number;
  expect: string | "absent";
}

export interface SyncStore {
  /** Metadata only. Computes any missing local shas before returning. */
  snapshot(): Promise<SyncSnapshot>;
  /** LF text of a local file (for conflict copies and pushes). */
  readText(path: WsPath): Promise<string>;
  commit(change: SyncCommit): Promise<{ skipped: WsPath[] }>;
}
