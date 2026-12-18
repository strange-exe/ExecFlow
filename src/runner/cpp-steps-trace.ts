// The host side of a C/C++ run with steps. The rewritten program (cpp-steps-rewrite.ts) calls three
// imports of module "execflow": line(L) before a statement, enter(K) when a function starts and
// leave(-1 or -2) when it returns or an exception leaves it. The program is untrusted: it can
// declare and call these imports itself with any numbers, and clear its own "tracing on" flag. So
// every call is checked here (ids and lines in range, a shadow call stack of bounded depth, at most
// TRACE_STEPS line events and MAX_TRACE_CALLS calls), and nothing is ever thrown back into it.
//
// Accepted events go into a buffer the page owns (a SharedArrayBuffer with cross-origin isolation),
// so the trace is still there after the page terminates the worker on Stop, the time limit or the
// output limit. The page reads it with readStepsTrace, which checks every number once more and
// builds the RunTrace that flowchart/trace.ts and steps.ts map onto the chart, as for Python.
import type { RunTrace } from "../core/types";
import { checkTrace, MAX_TRACE_CALLS, MAX_TRACE_CODES, TRACE_STEPS } from "./run-trace";

/** Shadow stack entries kept; deeper calls are counted (so enter and leave stay balanced) but not traced. */
export const MAX_STEPS_DEPTH = 10_000;

// Int32 layout: [0] event pairs written, [1] calls written, [2] partial (1: the trace is full),
// [3] calls refused; then the events (pairs: call, line; -1 returned, -2 an exception), then the
// calls (each one's code index). A call's -1 or -2 is an event too, so there is room for them.
const HEAD = 4;
const EVENT_INTS = 2 * (TRACE_STEPS + MAX_TRACE_CALLS);
/** Bytes of the buffer a run with steps needs (about 1.1 MB). */
export const STEPS_BYTES = 4 * (HEAD + EVENT_INTS + MAX_TRACE_CALLS);

/** What the host needs to know of the rewritten file. */
export interface StepsInfo {
  /** How many codes (functions) the file has. */
  codes: number;
  /** Codes that run untraced: an enter() for them is refused. */
  untraced: readonly number[];
  /** Lines in the file: line events outside 1..lines are refused. */
  lines: number;
}

export interface StepsImports {
  line(l: number): number;
  enter(k: number): number;
  leave(how: number): number;
}

/** A buffer for a run with steps: shared when the page is cross-origin isolated (it survives terminate()). */
export function createStepsBuffer(): SharedArrayBuffer | null {
  return globalThis.crossOriginIsolated ? new SharedArrayBuffer(STEPS_BYTES) : null;
}

/** The imports, writing into `buffer` (STEPS_BYTES long). */
export function createStepsHost(buffer: SharedArrayBuffer | ArrayBuffer, info: StepsInfo): StepsImports {
  const head = new Int32Array(buffer, 0, HEAD);
  const events = new Int32Array(buffer, 4 * HEAD, EVENT_INTS);
  const calls = new Int32Array(buffer, 4 * (HEAD + EVENT_INTS), MAX_TRACE_CALLS);
  const codes = Number.isSafeInteger(info.codes) ? Math.max(0, Math.min(info.codes, MAX_TRACE_CODES)) : 0;
  const untraced = new Set(info.untraced);
  const lines = Number.isSafeInteger(info.lines) ? Math.max(0, info.lines) : 0;
  let pairs = 0;
  let lineEvents = 0;
  let callCount = 0;
  let full = false;
  let refused = 0;
  /** Each traced frame's call number (-1: a frame entered after the calls ran out, untraced). */
  const stack = new Int32Array(MAX_STEPS_DEPTH);
  let depth = 0;
  /** Frames deeper than MAX_STEPS_DEPTH: counted so enter and leave stay balanced, never traced. */
  let over = 0;
  const refuse = () => Atomics.store(head, 3, ++refused);
  /** One (call, value) pair; its count is published after the data, so a reader never sees half a pair. */
  const pair = (serial: number, value: number) => {
    events[2 * pairs] = serial;
    events[2 * pairs + 1] = value;
    Atomics.store(head, 0, ++pairs);
  };
  const isInt = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n);
  return {
    // Returns the program's flag: 0 once the trace is full, so it stops calling (a speed-up only).
    line(l) {
      if (full) return 0;
      if (!isInt(l) || l < 1 || l > lines || over > 0 || depth === 0 || stack[depth - 1] < 0) return refuse(), 1;
      if (lineEvents >= TRACE_STEPS) {
        full = true;
        Atomics.store(head, 2, 1);
        return 0;
      }
      pair(stack[depth - 1], l);
      lineEvents++;
      return 1;
    },
    // Returns whether the frame is open (the program calls leave() for it only then).
    enter(k) {
      if (full) return 0;
      if (!isInt(k) || k < 0 || k >= codes || untraced.has(k)) return refuse(), 0;
      if (depth >= MAX_STEPS_DEPTH || over > 0) return over++, 1;
      if (callCount >= MAX_TRACE_CALLS) {
        stack[depth++] = -1; // balanced, never traced
        return 1;
      }
      calls[callCount] = k;
      stack[depth++] = callCount;
      Atomics.store(head, 1, ++callCount);
      return 1;
    },
    leave(how) {
      if (full) return 0;
      if (how !== -1 && how !== -2) return refuse(), 0;
      if (over > 0) return over--, 0;
      if (depth === 0) return refuse(), 0;
      const serial = stack[--depth];
      if (serial >= 0 && pairs < EVENT_INTS / 2) pair(serial, how);
      return 0;
    },
  };
}

/**
 * Binds the step imports into an import object made by cpp-wasi.ts importObject (which binds every
 * import a module declares, unknown ones to ENOSYS): only the three names, only if declared.
 */
export function bindStepsImports(imports: WebAssembly.Imports, host: StepsImports): void {
  const table = (imports as Record<string, Record<string, unknown> | undefined>).execflow;
  if (!table) return;
  for (const name of ["line", "enter", "leave"] as const) {
    if (Object.prototype.hasOwnProperty.call(table, name)) table[name] = host[name];
  }
}

/**
 * The page's reading of the buffer (after the run ended, trapped, or was stopped): a RunTrace with
 * the rewritten file's codes, or undefined when nothing in it is usable. Every number is checked
 * again: a pair with a call or line out of range is dropped.
 */
export function readStepsTrace(buffer: SharedArrayBuffer | ArrayBuffer, codes: RunTrace["codes"], lines: number): RunTrace | undefined {
  if (buffer.byteLength < STEPS_BYTES) return undefined;
  const head = new Int32Array(buffer, 0, HEAD);
  const pairs = Math.max(0, Math.min(Atomics.load(head, 0), EVENT_INTS / 2));
  const callCount = Math.max(0, Math.min(Atomics.load(head, 1), MAX_TRACE_CALLS));
  const callsIn = new Int32Array(buffer, 4 * (HEAD + EVENT_INTS), callCount).slice();
  // A call whose code isn't a traced one keeps its number (events refer to it) but none of its
  // events; the chart's mapping skips it too (no traced code of the chart has that index).
  const ok = Array.from(callsIn, (k) => k >= 0 && k < codes.length && codes[k].untraced !== true);
  const eventsIn = new Int32Array(buffer, 4 * HEAD, 2 * pairs).slice();
  const kept: number[] = [];
  for (let i = 0; i + 1 < eventsIn.length; i += 2) {
    const serial = eventsIn[i];
    const value = eventsIn[i + 1];
    if (!(serial >= 0 && serial < callCount && ok[serial])) continue;
    if (!(value === -1 || value === -2 || (value >= 1 && value <= lines))) continue;
    kept.push(serial, value);
  }
  return checkTrace({ codes, calls: callsIn, events: Int32Array.from(kept), partial: Atomics.load(head, 2) === 1 });
}
