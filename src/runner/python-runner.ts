// Drives the Python worker (adapted from Pocket Run's Runner, same author, MIT). Start-up is lazy
// (warmUp() or the first run), retried START_ATTEMPTS times, and a Run pressed meanwhile can be
// cancelled. Stopping escalates: a KeyboardInterrupt through shared memory first (the warm
// interpreter survives), then terminate + a fresh start if the program doesn't yield within GRACE_MS.
// The time limit pauses while the program waits for typed input.
//
// Packages: user code never runs before the worker's lockdown, and the lockdown removes fetch. So a
// run first asks the worker whether the program imports a supported package it hasn't loaded
// (parsing only); if so, the runner starts a worker that loads it before its lockdown and runs there.
// The package set only grows during a session; a package that fails to load isn't tried again until
// restart().
//
// Worker messages are untrusted (a program can post its own): diagnostics and written files are
// re-checked here, and nothing privileged ever follows from a worker message.

import type { RunHooks, RunRequest, RunResult, RunStatus, ToolDiagnostic, WorkspaceFile, WsPath } from "../core/types";
import { parentOf } from "../core/paths";
import { checkMemory } from "../core/run-memory";
import { createInputChannel, sendInput } from "./input-channel";
import type { FromPython, ToPython } from "./protocol";
import { checkDiagnostics } from "./python-diagnostics";
import { checkWritten, prepareRunFiles } from "./python-files";
import { nextPackageSet } from "./python-packages";
import { GRACE_MS, RunClock, START_ATTEMPTS } from "./run-clock";
import { checkTrace } from "./run-trace";

export type PythonState = "idle" | "booting" | "ready" | "running" | "failed";
export type StopReason = "timeout" | "stopped" | "output-limit";

/** Python's memory cap, from the runtime folder's name ("314.0.7-heap512"). */
const HEAP_MB = Number(/-heap(\d+)$/.exec(__PYODIDE_DIR__)?.[1] ?? 0);
/** A syntax check that hasn't answered by then is dropped. */
const CHECK_TIMEOUT_MS = 5000;
/**
 * How long start-up runs before its download is mentioned (B9, 2026-10-24): about a second, the
 * point where a wait needs words (DESIGN-REFERENCE 1D, feedback latency). A start from this
 * device's copy is quicker than that, so it never says "Downloading".
 */
export const DOWNLOAD_SHOWN_AFTER_MS = 1000;

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
/** At most this many outputs are read from one "out-batch" message (worker messages are untrusted). */
export const MAX_BATCH_PARTS = 100_000;

type Outcome = { kind: "result"; result: RunResult } | { kind: "need-packages"; packages: string[] };

const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");
const list = (names: readonly string[]) => names.join(", ");

/**
 * Said when Python's first start finds the device offline (python-download.ts): the runtime is
 * downloaded the first time Python is used, and kept for offline use from then on. A browser that
 * keeps nothing (`kept` false: no Cache Storage) downloads it at every start instead.
 */
export function offlineMessage(bytes: number = __PYODIDE_BYTES__, kept = true): string {
  const size = bytes > 0 ? ` (about ${Math.round(bytes / 1e6)} MB)` : "";
  if (!kept) return `This browser doesn't let ExecFlow keep Python on this device, so Python downloads${size} each time it starts, and this device is offline. Connect to the internet and press Run again.`;
  return `Python needs a one-time download${size} the first time it runs, and this device is offline. Connect to the internet and press Run again; after that, Python works offline too.`;
}

export class PythonRunner {
  state: PythonState = "idle";
  bootError = "";
  /** The last start failed because the runtime isn't on this device and the device is offline. */
  needsOnline = false;
  /** With needsOnline: false when this browser keeps nothing, so every start downloads. */
  protected kept = true;

  private listeners = new Set<(state: PythonState) => void>();
  // Protected (not private) for the Python console (python-console.ts), which drives a worker of
  // its own the same way: the same start-up, interrupt and input channel.
  protected worker: Worker | null = null;
  protected interrupt: SharedArrayBuffer | null = null;
  protected input: SharedArrayBuffer | null = null;
  protected ready: Promise<void> = Promise.resolve();
  protected generation = 0;
  /** Packages the current (or starting) worker loads. */
  protected packages: string[] = [];
  /** What this build can load, as reported by a worker before any user code ran. */
  protected available: string[] = [];
  /** A start of this page succeeded, so the runtime on this device was re-checked (ToPython init). */
  private runtimeVerified = false;
  /** Packages that failed to load, and why. */
  protected unavailable = new Map<string, string>();
  protected active: { stop: (why: StopReason) => void; provideInput?: (text: string | null) => void } | null = null;
  private checks = new Map<number, { path: WsPath; resolve: (d: ToolDiagnostic[] | null) => void; timer: ReturnType<typeof setTimeout> }>();
  private latestCheck = new Map<WsPath, number>();
  private checkSeq = 0;
  private restartAfterRun = false;
  /**
   * The folder whose program last ran in this interpreter (null: none yet). A program can leave
   * hooks in memory (builtins, sys.meta_path, files outside /workspace) that later runs would pick
   * up, so a program from another folder (say, one opened from a shared link) gets a fresh one.
   */
  private ranIn: string | null = null;
  /** The current start's download, as its worker reports it (null when not starting). */
  private download: { loaded: number; total: number; done: boolean; since: number } | null = null;

  /** `consoleMode`: the worker also sets up an interactive session (ToPython init `console`). */
  constructor(private readonly createWorker: () => Worker, private readonly consoleMode = false) {}

  /**
   * The start-up download worth showing: bytes so far and in all (total 0: not known), once the
   * start has taken DOWNLOAD_SHOWN_AFTER_MS and while bytes are still coming; else null.
   */
  downloadShown(): { loaded: number; total: number } | null {
    const d = this.download;
    if (!d || this.state !== "booting" || d.done) return null;
    if (d.total > 0 ? d.loaded >= d.total : d.loaded === 0) return null;
    if (performance.now() - d.since < DOWNLOAD_SHOWN_AFTER_MS) return null;
    return { loaded: d.loaded, total: d.total };
  }

  private onProgress(data: { loaded: unknown; total: unknown; done: unknown }) {
    const d = this.download;
    if (!d || this.state !== "booting" || !isCount(data.loaded) || !isCount(data.total)) return;
    this.download = { ...d, loaded: data.loaded, total: data.total, done: data.done === true };
    this.setState(this.state); // listeners redraw (the status bar, a run's header)
  }

  /**
   * While a run waits for start-up: "Downloading Python" with its bytes once the download is worth
   * showing (downloadShown), and "Starting Python" again once every byte is in. Returns the
   * function that stops following.
   */
  protected followStart(hooks: RunHooks): () => void {
    let shown = false;
    const update = () => {
      if (this.state !== "booting") return;
      const progress = this.downloadShown();
      if (progress) hooks.onPhase("downloading", "Python", progress);
      else if (shown) hooks.onPhase("booting");
      shown = progress !== null;
    };
    // boot() tells the listeners when the start has taken DOWNLOAD_SHOWN_AFTER_MS.
    this.listeners.add(update);
    update();
    return () => void this.listeners.delete(update);
  }

  /** Calls `fn` on every state change; returns a function that stops it. */
  onState(fn: (state: PythonState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  protected setState(state: PythonState) {
    this.state = state;
    for (const fn of this.listeners) fn(state);
  }

  /** Starts Python now (e.g. when a .py file is opened), so the first run doesn't wait for it. */
  warmUp() {
    if (this.state === "idle" || this.state === "failed") this.boot();
  }

  /** A fresh interpreter ("Restart Python"); packages that failed to load are tried again. */
  restart() {
    this.unavailable.clear();
    if (this.active) {
      this.restartAfterRun = true; // run() replaces the interpreter once the program has stopped
      this.active.stop("stopped");
    } else {
      this.recycle();
    }
  }

  /** Ask the running program to stop (the user pressed Stop). Also cancels a run waiting for start-up. */
  stop() {
    this.active?.stop("stopped");
  }

  /** Answers the program's request for input: a line (with "\n") or null for end of input. */
  provideInput(text: string | null) {
    this.active?.provideInput?.(text);
  }

  // ---------------------------------------------------------------- start-up

  protected boot() {
    const gen = ++this.generation;
    this.download = { loaded: 0, total: 0, done: false, since: performance.now() };
    this.needsOnline = false;
    this.setState("booting");
    // A download that is still going after DOWNLOAD_SHOWN_AFTER_MS is shown then, even if no new
    // bytes arrive at that moment (a stalled connection): the listeners redraw.
    setTimeout(() => {
      if (gen === this.generation && this.state === "booting") this.setState("booting");
    }, DOWNLOAD_SHOWN_AFTER_MS + 1);
    this.ready = (async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          await this.startWorker(gen);
          if (gen === this.generation) {
            this.download = null;
            this.setState("ready");
          }
          return;
        } catch (e) {
          if (gen !== this.generation) return; // superseded by a newer start
          if (attempt >= START_ATTEMPTS || (e as { retry?: boolean }).retry === false) {
            this.bootError = (e as Error).message;
            this.needsOnline = (e as { offline?: boolean }).offline === true;
            this.kept = (e as { kept?: boolean }).kept !== false;
            this.download = null;
            this.setState("failed");
            throw e;
          }
          await new Promise((r) => setTimeout(r, 250 * attempt));
          // A newer start (restart(), a new package set) began while this one waited: another
          // attempt would replace that start's worker with one that is then discarded.
          if (gen !== this.generation) return;
        }
      }
    })();
    this.ready.catch(() => {}); // surfaced through state; run() reports it
  }

  /** One attempt to start the runtime; rejects (and discards the worker) if it can't start. */
  private startWorker(gen: number): Promise<void> {
    const worker = this.createWorker();
    this.worker = worker;
    const interrupt = globalThis.crossOriginIsolated ? new SharedArrayBuffer(1) : null;
    const input = createInputChannel();
    this.interrupt = interrupt;
    this.input = input;
    const packages = this.packages;
    const started = new Promise<void>((resolve, reject) => {
      // Both listeners only cover start-up; they are removed as soon as it succeeds or fails.
      const detach = () => {
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
      };
      const fail = (message: string, retry = true, offline = false, kept = true) => {
        detach();
        worker.terminate();
        reject(Object.assign(new Error(message), { retry, offline, kept }));
      };
      const onError = (e: ErrorEvent) => {
        e.preventDefault(); // handled here (we retry); otherwise browsers also report it as uncaught
        fail(e.message || "the runtime failed to start");
      };
      const onMessage = ({ data }: MessageEvent<FromPython>) => {
        // Sent while Pyodide loads, before any user code (still type-checked in onProgress).
        if (data.type === "progress") return void (gen === this.generation && this.onProgress(data));
        if (data.type !== "ready" && data.type !== "boot-failed") return;
        if (data.type === "boot-failed") return fail(String(data.error), data.retry !== false, data.offline === true, data.kept !== false);
        detach();
        // Ready even if superseded: that worker's check of the runtime passed all the same.
        this.runtimeVerified = true;
        if (gen !== this.generation) {
          worker.terminate();
          return reject(new Error("superseded"));
        }
        // Sent before any user code ran, so it can be believed (still type-checked).
        this.available = isStringList(data.available) ? data.available : [];
        worker.addEventListener("message", this.onChecked);
        resolve();
      };
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
    });
    worker.postMessage({ type: "init", interrupt, input, packages, verifyRuntime: !this.runtimeVerified, ...(this.consoleMode ? { console: true } : {}) } satisfies ToPython);
    return started;
  }

  /** Replaces the worker (after a hard kill, a MemoryError, or with a new package set). */
  protected recycle() {
    this.worker?.terminate();
    this.worker = null;
    this.ranIn = null;
    for (const id of [...this.checks.keys()]) this.settleCheck(id, null);
    this.boot();
  }

  /** Waits for the runtime, unless the run is cancelled first. */
  protected whenReady(cancelled: Promise<"cancelled">): Promise<"ready" | "failed" | "cancelled"> {
    return Promise.race([this.ready.then(() => "ready" as const, () => "failed" as const), cancelled]);
  }

  // ---------------------------------------------------------------- runs

  async run(req: RunRequest, hooks: RunHooks): Promise<RunResult> {
    if (this.active) throw new Error("a program is already running");
    const prepared = req.lang === "python" ? prepareRunFiles(req.files, req.entry) : { ok: false as const, reason: "The Python runner only runs Python files." };
    if (!prepared.ok) return { status: "error", exitCode: null, diagnostics: [], message: prepared.reason, ms: {} };
    const files = prepared.files;
    const known = new Set(files.map((f) => f.path));

    // A Run pressed while the runtime is still starting (or loading packages) waits for it, and
    // must be cancellable during that wait too. The time limit only starts once the program runs.
    let cancel!: () => void;
    const cancelled = new Promise<"cancelled">((resolve) => { cancel = () => resolve("cancelled"); });
    const outer = { stop: () => cancel() };
    const folder = parentOf(req.entry);
    if (this.ranIn !== null && this.ranIn !== folder) this.recycle();
    this.active = outer;
    const stopped: RunResult = { status: "stopped", exitCode: null, diagnostics: [], ms: {} };
    try {
      let packageCheck = true;
      let note: string | undefined;
      for (;;) {
        if (this.state === "idle" || this.state === "failed") this.boot();
        let unfollow = () => {};
        if (this.state === "booting") {
          hooks.onPhase("booting");
          unfollow = this.followStart(hooks);
        }
        const waited = await this.whenReady(cancelled).finally(unfollow);
        if (waited === "cancelled") return stopped;
        if (waited === "failed") {
          const message = this.needsOnline ? offlineMessage(undefined, this.kept) : `Python couldn't start: ${this.bootError}`;
          return { status: "unavailable", exitCode: null, diagnostics: [], message, ms: {} };
        }

        const outcome = await this.execute(req, files, known, hooks, packageCheck, outer);
        if (outcome.kind === "result") {
          if (note && !outcome.result.message) outcome.result.message = note;
          return outcome.result;
        }
        // The program imports packages this interpreter doesn't have: start one that loads them.
        packageCheck = false; // never loop: the next attempt runs whatever is loaded
        const next = nextPackageSet(this.packages, outcome.packages, this.available);
        if (!next) continue;
        const previous = this.packages;
        const added = next.filter((p) => !previous.includes(p));
        this.packages = next;
        this.recycle();
        hooks.onPhase("downloading", list(added));
        const loaded = await this.whenReady(cancelled);
        if (loaded === "cancelled") return stopped;
        if (loaded === "failed") {
          for (const p of added) this.unavailable.set(p, this.bootError);
          note = `${list(added)} couldn't be loaded (${this.bootError}), so the program ran without ${added.length > 1 ? "them" : "it"}.`;
          this.packages = previous;
          this.recycle();
        }
      }
    } finally {
      this.active = null;
      if (this.restartAfterRun) {
        this.restartAfterRun = false;
        this.recycle();
      }
    }
  }

  /** Sends one run to the current worker and follows it to the end (or to a need-packages reply). */
  private execute(req: RunRequest, files: WorkspaceFile[], known: ReadonlySet<WsPath>, hooks: RunHooks, packageCheck: boolean, outer: NonNullable<PythonRunner["active"]>): Promise<Outcome> {
    return new Promise<Outcome>((resolve) => {
      const started = performance.now();
      const worker = this.worker!;
      const interrupt = this.interrupt;
      const input = this.input;
      let written = 0;
      let reason: StopReason | null = null;
      let hardKill: ReturnType<typeof setTimeout> | undefined;
      let waitingForInput = false;

      const finish = (outcome: Outcome, recycle: boolean) => {
        clock.stop();
        clearTimeout(hardKill);
        worker.removeEventListener("message", onMessage);
        this.active = outer;
        if (interrupt) Atomics.store(new Uint8Array(interrupt), 0, 0);
        if (recycle) this.recycle();
        else this.setState("ready");
        resolve(outcome);
      };

      const stop = (why: StopReason) => {
        if (reason) return;
        reason = why;
        if (interrupt) Atomics.store(new Uint8Array(interrupt), 0, 2); // SIGINT
        // A program asleep waiting for input can't see the interrupt: wake it with end of input.
        if (waitingForInput && input) {
          waitingForInput = false;
          sendInput(input, null);
        }
        hardKill = setTimeout(() => {
          const ms = performance.now() - started - clock.waitedMs;
          const message = "The program didn't respond to the interrupt, so Python was restarted.";
          finish({ kind: "result", result: { status: why, exitCode: null, diagnostics: [], message, ms: { run: ms } } }, true);
        }, interrupt ? GRACE_MS : 0);
      };

      const provideInput = (text: string | null) => {
        if (!waitingForInput || !input || reason) return;
        waitingForInput = false;
        sendInput(input, text);
        clock.resume();
      };

      const output = (stream: unknown, raw: unknown) => {
        if (reason === "output-limit" || typeof raw !== "string") return;
        const room = req.limits.outputCap - written;
        const text = raw.length > room ? raw.slice(0, room) : raw;
        written += text.length;
        if (text) hooks.onOutput(stream === "stderr" ? "stderr" : "stdout", text);
        if (text.length < raw.length) stop("output-limit");
      };

      const onMessage = ({ data }: MessageEvent<FromPython>) => {
        if (data.type === "out") {
          output(data.stream, data.text);
        } else if (data.type === "out-batch") {
          // Several outputs in order, one message (a program alternating stdout and stderr).
          if (!Array.isArray(data.parts)) return;
          for (const part of data.parts.slice(0, MAX_BATCH_PARTS)) {
            if (typeof part !== "object" || part === null) continue;
            output(part.stream, part.text);
          }
        } else if (data.type === "input-request") {
          if (!input || waitingForInput) return;
          // Stop (or the time limit) landed just before the program blocked on input, so it hasn't
          // seen the interrupt: wake it now (end of input; the worker then raises it) rather than
          // leave it asleep until the hard kill restarts Python.
          if (reason) return sendInput(input, null);
          waitingForInput = true;
          clock.pause();
          hooks.onInputRequest();
        } else if (data.type === "need-packages") {
          // Only ever an answer to packageCheck, sent before any user code runs. A program can post
          // its own; accepted every time, each one would restart the run with a fresh time limit.
          if (!packageCheck) return;
          if (reason) return finish({ kind: "result", result: { status: reason, exitCode: null, diagnostics: [], ms: {} } }, false);
          finish({ kind: "need-packages", packages: isStringList(data.packages) ? data.packages : [] }, false);
        } else if (data.type === "done") {
          const exitCode = Number.isSafeInteger(data.exitCode) ? data.exitCode : null;
          const oom = data.outOfMemory === true;
          const status: RunStatus = reason ?? (oom ? "crashed" : exitCode === 0 ? "ok" : "error");
          const result: RunResult = {
            status,
            exitCode,
            diagnostics: checkDiagnostics(data.diagnostics, known),
            written: checkWritten(data.written),
            ms: { run: typeof data.ms === "number" && data.ms >= 0 ? data.ms : performance.now() - started - clock.waitedMs },
          };
          const trace = checkTrace(data.trace);
          if (trace) result.trace = trace;
          const memory = checkMemory(data.memoryBytes, HEAP_MB * 1024 * 1024, true);
          if (memory) result.memory = memory;
          const skipped = Number.isSafeInteger(data.writtenSkipped) ? data.writtenSkipped : 0;
          if (oom) result.message = `Python ran out of memory (its limit is ${HEAP_MB} MB).`;
          else if (skipped > 0) result.message = `The program also wrote ${skipped} file${skipped > 1 ? "s" : ""} that can't be saved to your files (not text, larger than 1 MB, or more than 20 files).`;
          finish({ kind: "result", result }, data.recycle === true);
        }
      };

      const clock = new RunClock(req.limits.timeoutMs, () => stop("timeout"));
      this.active = { stop, provideInput };
      worker.addEventListener("message", onMessage);
      this.setState("running");
      hooks.onPhase("running");
      this.ranIn = parentOf(req.entry); // from here on, this program's code is in the interpreter
      const msg: ToPython = {
        type: "run",
        files,
        entry: req.entry,
        cwd: parentOf(req.entry), // like `cd folder && python main.py`: open("data.txt") finds files next to it
        stdin: req.stdin,
        args: req.args ?? [],
        packageCheck,
        unavailable: [...this.unavailable.keys()],
      };
      worker.postMessage(msg);
    });
  }

  // ---------------------------------------------------------------- idle syntax checks

  /**
   * Compiles `text` as the Python file `path` without running it. Resolves null when Python isn't
   * ready, a program is running, or a newer check of the same file was sent (stale reply).
   */
  check(path: WsPath, text: string): Promise<ToolDiagnostic[] | null> {
    if (this.state !== "ready" || this.active || !this.worker || !path.endsWith(".py")) return Promise.resolve(null);
    // A program can leave hooks that outlive its run (sys.addaudithook sees every compile's source),
    // so another folder's text never goes to the interpreter it ran in: as a run from that folder
    // would, this starts a fresh one, which checks the file next time (audit run-4, lead 2).
    if (this.ranIn !== null && this.ranIn !== parentOf(path)) {
      this.recycle();
      return Promise.resolve(null);
    }
    const id = ++this.checkSeq;
    this.latestCheck.set(path, id);
    const worker = this.worker;
    return new Promise((resolve) => {
      this.checks.set(id, { path, resolve, timer: setTimeout(() => this.settleCheck(id, null), CHECK_TIMEOUT_MS) });
      worker.postMessage({ type: "check", id, path, text } satisfies ToPython);
    });
  }

  private onChecked = ({ data }: MessageEvent<FromPython>) => {
    if (data.type === "checked" && Number.isSafeInteger(data.id)) this.settleCheck(data.id, data.diagnostics);
  };

  private settleCheck(id: number, raw: unknown) {
    const pending = this.checks.get(id);
    if (!pending) return;
    this.checks.delete(id);
    clearTimeout(pending.timer);
    const current = this.latestCheck.get(pending.path) === id;
    if (current) this.latestCheck.delete(pending.path);
    pending.resolve(raw === null || !current ? null : checkDiagnostics(raw, new Set([pending.path])));
  }
}

// ---------------------------------------------------------------- the app's Python runtime

/** A new Python worker (one interpreter); the console (python-console.ts) starts its own the same way. */
export const createPythonWorker = (): Worker => new Worker(new URL("../workers/python.worker.ts", import.meta.url), { type: "module" });
const python = new PythonRunner(createPythonWorker);

/** Runs a Python program; see RunRequest/RunResult in core/types.ts. Throws if one is already running. */
export const run = (req: RunRequest, hooks: RunHooks): Promise<RunResult> => python.run(req, hooks);
export const stop = (): void => python.stop();
export const provideInput = (text: string | null): void => python.provideInput(text);
export const check = (path: WsPath, text: string): Promise<ToolDiagnostic[] | null> => python.check(path, text);
export const warmUp = (): void => python.warmUp();
export const restart = (): void => python.restart();
export const state = (): PythonState => python.state;
export const onState = (fn: (state: PythonState) => void): (() => void) => python.onState(fn);
export const downloadShown = (): { loaded: number; total: number } | null => python.downloadShown();
/** Python couldn't start because it was never downloaded here and the device is offline. */
export const needsOnline = (): boolean => python.state === "failed" && python.needsOnline;
