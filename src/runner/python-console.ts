// The interactive Python console's interpreter (Developer profile; console-view.ts is its view).
//
// Its own worker, never the runner's: a session keeps names, imports and whatever else a person
// changed (builtins, sys.modules, files outside /workspace) between inputs, and none of it may reach
// a normal Run or the editor's syntax checks, which use the runner's interpreter. The worker is the
// same python.worker.ts, started in console mode (ToPython init `console`): the same download,
// memory snapshot, packages and lockdown (storage, network, cross-tab APIs and its own postMessage
// removed before any input runs, refusing to start if one is still reachable).
//
// Each input gets what a run gets: the time limit (paused while it waits for typed input), the
// output limit, and Stop. Stop and the limits interrupt through shared memory first, so the session
// survives; an input that doesn't yield within GRACE_MS is killed with its worker and a new session
// starts, and the outcome says so. Nothing starts until the first input (or Start Python).
//
// Worker messages are untrusted (a program can post its own if it ever got postMessage back):
// everything read here is type-checked, only replies to the current input count, and nothing
// privileged follows from them.

import type { RunHooks, RunLimits, WorkspaceFile, WsPath } from "../core/types";
import { parentOf } from "../core/paths";
import { sendInput } from "./input-channel";
import type { FromPython, ToPython } from "./protocol";
import { prepareRunFiles } from "./python-files";
import { nextPackageSet } from "./python-packages";
import { MAX_BATCH_PARTS, offlineMessage, PythonRunner, type StopReason } from "./python-runner";
import { GRACE_MS, RunClock } from "./run-clock";

/** Python's memory cap, from the runtime folder's name ("314.0.7-heap512"). */
const HEAP_MB = Number(/-heap(\d+)$/.exec(__PYODIDE_DIR__)?.[1] ?? 0);

export type ConsoleHooks = RunHooks;

/** What to run: an input typed in the console, or a file run in the session ("Run file in console"). */
export type ConsoleInput = { kind: "source"; source: string } | { kind: "file"; files: WorkspaceFile[]; entry: WsPath };

export type ConsoleStatus = "more" | "ok" | "error" | "stopped" | "timeout" | "output-limit" | "need-packages" | "unavailable";

export interface ConsoleOutcome {
  status: ConsoleStatus;
  /** One plain sentence when the status alone doesn't explain it. */
  message?: string;
  /** The session ended and a new one started (its names are gone). */
  restarted?: boolean;
  /** Running time, excluding time spent waiting for typed input. */
  ms?: number;
}

const DONE_STATUSES = new Set(["more", "ok", "error", "interrupted", "exit", "oom", "need-packages"]);
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");
const list = (names: readonly string[]) => names.join(", ");

export class PythonConsole extends PythonRunner {
  private seq = 0;
  /** Something ran in this session (its names would be lost by a restart). */
  private used = false;
  /** Packages a restart loads: asked for by an input after the session had names. */
  private wanted: string[] = [];

  constructor(createWorker: () => Worker) {
    super(createWorker, true);
  }

  /** Whether a session exists (its worker started or is starting). */
  started(): boolean {
    return this.worker !== null;
  }

  /** Starts Python for the console now (the view's "Start Python"), without running anything. */
  start(): void {
    if (this.state === "idle" || this.state === "failed") this.boot();
  }

  /**
   * "Restart console": a fresh session, with any package an input asked for. A running input is
   * stopped first and the session replaced once it has ended. Nothing starts if no session had.
   */
  override restart(): void {
    this.unavailable.clear();
    if (this.wanted.length) {
      this.packages = nextPackageSet(this.packages, this.wanted, this.available) ?? this.packages;
      this.wanted = [];
    }
    if (this.active) {
      this.restartAfter = true;
      this.active.stop("stopped");
    } else if (this.started()) {
      this.recycle();
    }
  }

  /** Ends the session and frees its memory (the profile is no longer Developer). Nothing restarts. */
  close(): void {
    this.closing = true;
    this.active?.stop("stopped");
    this.generation++; // a start still under way is discarded when it answers
    this.worker?.terminate();
    this.worker = null;
    this.used = false;
    this.setState("idle");
  }

  protected override recycle(): void {
    this.used = false;
    this.restartAfter = false; // a session replaced for any reason is the fresh one asked for
    if (this.closing) {
      this.worker?.terminate();
      this.worker = null;
      return;
    }
    super.recycle();
  }

  /** Restart console was pressed while an input ran: replace the session when it ends. */
  private restartAfter = false;
  /** close() was called: nothing starts again until the next input. */
  private closing = false;

  /** Runs one input in the session. Throws if one is already running. */
  async submit(what: ConsoleInput, hooks: ConsoleHooks, limits: RunLimits): Promise<ConsoleOutcome> {
    if (this.active) throw new Error("an input is already running");
    this.closing = false;
    let message: Extract<ToPython, { type: "console" | "console-file" }>;
    if (what.kind === "file") {
      const prepared = prepareRunFiles(what.files, what.entry);
      if (!prepared.ok) return { status: "error", message: prepared.reason };
      message = { type: "console-file", id: 0, files: prepared.files, entry: what.entry, cwd: parentOf(what.entry) };
    } else {
      message = { type: "console", id: 0, source: what.source };
    }

    let cancel!: () => void;
    const cancelled = new Promise<"cancelled">((resolve) => { cancel = () => resolve("cancelled"); });
    const outer = { stop: () => cancel() };
    this.active = outer;
    let note: string | undefined;
    let retried = false;
    try {
      for (;;) {
        if (this.state === "idle" || this.state === "failed") this.boot();
        let unfollow = () => {};
        if (this.state === "booting") {
          hooks.onPhase("booting");
          unfollow = this.followStart(hooks);
        }
        const waited = await this.whenReady(cancelled).finally(unfollow);
        if (waited === "cancelled") return { status: "stopped" };
        if (waited === "failed") {
          return { status: "unavailable", message: this.needsOnline ? offlineMessage(undefined, this.kept) : `Python couldn't start: ${this.bootError}` };
        }
        const outcome = await this.exchange({ ...message, id: ++this.seq }, hooks, limits, outer);
        if (outcome.kind === "done") {
          if (note && !outcome.result.message) outcome.result.message = note;
          return outcome.result;
        }
        // The input imports a package this session hasn't loaded (nothing ran).
        const next = nextPackageSet(this.packages, outcome.packages.filter((p) => !this.unavailable.has(p)), this.available);
        if (!next) return { status: "error", message: `${list(outcome.packages)} can't be loaded in the console.` };
        const added = next.filter((p) => !this.packages.includes(p));
        if (this.used || retried) {
          // Loading it means a new interpreter: the session's names would go. Say so; Restart console loads it.
          this.wanted = [...new Set([...this.wanted, ...added])];
          return { status: "need-packages", message: `${list(added)} isn't loaded in this console yet. Restart console loads it (and clears the session's names); then run the import again.` };
        }
        retried = true;
        const previous = this.packages;
        this.packages = next;
        this.recycle();
        hooks.onPhase("downloading", list(added));
        const loaded = await this.whenReady(cancelled);
        if (loaded === "cancelled") return { status: "stopped" };
        if (loaded === "failed") {
          for (const p of added) this.unavailable.set(p, this.bootError);
          note = `${list(added)} couldn't be loaded (${this.bootError}), so the console started without ${added.length > 1 ? "them" : "it"}.`;
          this.packages = previous;
          this.recycle();
        }
      }
    } finally {
      this.active = null;
      if (this.restartAfter) {
        this.restartAfter = false;
        if (this.started()) this.recycle();
      }
    }
  }

  /** Sends one input to the worker and follows it to its end. */
  private exchange(
    msg: Extract<ToPython, { type: "console" | "console-file" }>,
    hooks: ConsoleHooks,
    limits: RunLimits,
    outer: { stop: () => void },
  ): Promise<{ kind: "done"; result: ConsoleOutcome } | { kind: "need-packages"; packages: string[] }> {
    return new Promise((resolve) => {
      const started = performance.now();
      const worker = this.worker!;
      const interrupt = this.interrupt;
      const input = this.input;
      let written = 0;
      let reason: StopReason | null = null;
      let hardKill: ReturnType<typeof setTimeout> | undefined;
      let waitingForInput = false;
      const ms = () => performance.now() - started - clock.waitedMs;

      const finish = (outcome: { kind: "done"; result: ConsoleOutcome } | { kind: "need-packages"; packages: string[] }, recycle: boolean) => {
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
        // An input asleep waiting for typed input can't see the interrupt: wake it with end of input.
        if (waitingForInput && input) {
          waitingForInput = false;
          sendInput(input, null);
        }
        hardKill = setTimeout(() => {
          finish({ kind: "done", result: { status: why, restarted: true, ms: ms(), message: "The input didn't respond to the interrupt, so the console was restarted; the session's names are gone." } }, true);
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
        const room = limits.outputCap - written;
        const text = raw.length > room ? raw.slice(0, room) : raw;
        written += text.length;
        if (text) hooks.onOutput(stream === "stderr" ? "stderr" : "stdout", text);
        if (text.length < raw.length) stop("output-limit");
      };

      const onMessage = ({ data }: MessageEvent<FromPython>) => {
        if (typeof data !== "object" || data === null) return;
        if (data.type === "out") output(data.stream, data.text);
        else if (data.type === "out-batch") {
          if (!Array.isArray(data.parts)) return;
          for (const part of data.parts.slice(0, MAX_BATCH_PARTS)) {
            if (typeof part === "object" && part !== null) output(part.stream, part.text);
          }
        } else if (data.type === "input-request") {
          if (!input || waitingForInput) return;
          if (reason) return sendInput(input, null);
          waitingForInput = true;
          clock.pause();
          hooks.onInputRequest();
        } else if (data.type === "console-done") {
          if (data.id !== msg.id || !DONE_STATUSES.has(data.status)) return;
          const recycle = data.recycle === true;
          if (data.status === "need-packages") {
            if (reason) return finish({ kind: "done", result: { status: reason, ms: ms() } }, false);
            return finish({ kind: "need-packages", packages: isStringList(data.packages) ? data.packages : [] }, false);
          }
          if (data.status === "more") return finish({ kind: "done", result: { status: "more" } }, false);
          this.used = true;
          const result: ConsoleOutcome = { status: "ok", ms: ms() };
          if (data.status === "oom") {
            result.status = "error";
            result.message = `Python ran out of memory (its limit is ${HEAP_MB} MB), so the console was restarted; the session's names are gone.`;
          } else if (data.status === "exit") {
            result.message = "The session ended (exit), so the console started a new one; its names are gone.";
          } else if (data.status === "interrupted") {
            result.status = reason ?? "stopped";
          } else if (data.status === "error") {
            result.status = reason ?? "error";
          } else if (reason) {
            result.status = reason;
          }
          const ends = recycle || data.status === "oom" || data.status === "exit";
          if (ends) {
            result.restarted = true;
            result.message ??= "Python had to be restarted after that input, so the console started a new session; its names are gone.";
          }
          finish({ kind: "done", result }, ends);
        }
      };

      const clock = new RunClock(limits.timeoutMs, () => stop("timeout"));
      this.active = { stop, provideInput };
      worker.addEventListener("message", onMessage);
      this.setState("running");
      hooks.onPhase("running");
      worker.postMessage(msg);
    });
  }
}
