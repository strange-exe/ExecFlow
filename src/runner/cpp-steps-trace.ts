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
//
// With values (cpp-steps-values.ts) a fourth import, decl(slot, address, size, kind), registers a
// variable of the running call; at each line event the host reads the registered variables that are
// in scope there out of the program's memory and records the ones that changed, into a second
// buffer the page owns. Reads are bounded by the kind (at most 8 bytes a variable), never by the
// program, and only inside the memory as it is at that moment.
import type { RunTrace } from "../core/types";
import { checkTrace, MAX_TRACE_CALLS, MAX_TRACE_CODES, TRACE_STEPS, VALUE_STEPS } from "./run-trace";
import { checkValuesMap, KIND, MAX_SLOTS, readValues, RECORD_INTS, sizeFits, VALUES_BYTES, VALUES_HEAD, VALUES_POOL, VAR_LOOP, VAR_UNSET, type StepsValues } from "./cpp-steps-values";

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
  /** With values only: a variable of the running call is at `addr` (`size` bytes of `kind`). */
  decl(slot: number, addr: number, size: number, kind: number): void;
}

/** The host: the imports, and (with values) the program's memory to read them from, once it exists. */
export interface StepsHost extends StepsImports {
  bindMemory(memory: WebAssembly.Memory): void;
}

/** A run with values: the buffer the records go into (VALUES_BYTES long) and the rewrite's table. */
export interface ValuesSetup {
  buffer: SharedArrayBuffer | ArrayBuffer;
  map: StepsValues;
}

/** A buffer for a run with steps: shared when the page is cross-origin isolated (it survives terminate()). */
export function createStepsBuffer(): SharedArrayBuffer | null {
  return globalThis.crossOriginIsolated ? new SharedArrayBuffer(STEPS_BYTES) : null;
}

/** The imports, writing into `buffer` (STEPS_BYTES long), and with `values` the variables' records too. */
export function createStepsHost(buffer: SharedArrayBuffer | ArrayBuffer, info: StepsInfo, values?: ValuesSetup): StepsHost {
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
  // With values: each open frame's registered variables (null: a run without values, or a table
  // that doesn't check out, so nothing is recorded and every decl is refused).
  const map = values && values.buffer.byteLength >= VALUES_BYTES ? checkValuesMap(values.map, codes, lines) : null;
  const vars = map && values ? createVariables(values.buffer, map) : null;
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
      vars?.sample(depth - 1, pairs - 1, l);
      return 1;
    },
    // Returns whether the frame is open (the program calls leave() for it only then).
    enter(k) {
      if (full) return 0;
      if (!isInt(k) || k < 0 || k >= codes || untraced.has(k)) return refuse(), 0;
      if (depth >= MAX_STEPS_DEPTH || over > 0) return over++, 1;
      if (callCount >= MAX_TRACE_CALLS) {
        vars?.open(depth, -1);
        stack[depth++] = -1; // balanced, never traced
        return 1;
      }
      calls[callCount] = k;
      vars?.open(depth, k);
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
      vars?.close(depth);
      if (serial >= 0 && pairs < EVENT_INTS / 2) pair(serial, how);
      return 0;
    },
    decl(slot, addr, size, kind) {
      if (full || !vars) return;
      if (over > 0 || depth === 0 || stack[depth - 1] < 0) return vars.refuse();
      vars.decl(depth - 1, slot, addr, size, kind);
    },
    bindMemory(memory) {
      vars?.bind(memory);
    },
  };
}

// Per registered variable of an open frame: address, size | kind << 8, state, the bytes last recorded.
const STRIDE = 5;
const SHOWN = 1; // its value is on the page (a record was written and no "gone" since)
const SET = 2; // written since its declaration (or declared with a value)
const SHOWN_UNSET = 4; // what is on the page says "not set yet"
/** Ints of frame storage at most: every frame at the depth limit with every slot. */
const MAX_FRAME_INTS = MAX_STEPS_DEPTH * MAX_SLOTS * STRIDE;

/** The variables' side of the host: frames of registered variables, and the records. */
function createVariables(buffer: SharedArrayBuffer | ArrayBuffer, map: StepsValues) {
  const head = new Int32Array(buffer, 0, VALUES_HEAD);
  const pool = new Int32Array(buffer, 4 * VALUES_HEAD, VALUES_POOL);
  Atomics.store(head, 1, -1);
  const slots = map.vars.map((v) => v.length);
  const flags = map.vars.map((v) => Int32Array.from(v, (x) => x.flags));
  const rows = map.rows.map((r) => Int32Array.from(r));
  // Frames: frame d's slots start at base[d]; storage grows by doubling, never past MAX_FRAME_INTS.
  let table = new Int32Array(256 * STRIDE);
  const base = new Int32Array(MAX_STEPS_DEPTH + 1);
  const code = new Int32Array(MAX_STEPS_DEPTH);
  /** Slots the frame's last event's statement writes: set at its next event. */
  const pending = new Int32Array(MAX_STEPS_DEPTH);
  let used = 0;
  let stopped = false;
  let refused = 0;
  let events = 0;
  let memory: WebAssembly.Memory | null = null;
  let seen: ArrayBufferLike | null = null;
  let view: DataView | null = null;
  /** The memory as it is now: it can grow (a new buffer) while the program runs. */
  const mem = (): DataView | null => {
    if (!memory) return null;
    const b = memory.buffer;
    if (b !== seen) {
      seen = b;
      view = new DataView(b);
    }
    return view;
  };
  const isInt = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n);
  /** A row's three masks for `line` in code k (binary search; none: nothing in scope). */
  const rowOf = (k: number, line: number): [number, number, number] => {
    const r = rows[k];
    let lo = 0;
    let hi = r.length / 4 - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const at = r[4 * mid];
      if (at === line) return [r[4 * mid + 1], r[4 * mid + 2], r[4 * mid + 3]];
      if (at < line) lo = mid + 1;
      else hi = mid - 1;
    }
    return [0, 0, 0];
  };
  /** One record; its length is published after its data, so a reader never sees half of one. */
  const record = (words: number[]) => {
    pool.set(words, used);
    used += words.length;
    Atomics.store(head, 0, used);
  };
  return {
    refuse() {
      Atomics.store(head, 2, ++refused);
    },
    bind(m: WebAssembly.Memory) {
      memory = m;
    },
    open(d: number, k: number) {
      const n = k >= 0 ? slots[k] : 0;
      const from = base[d];
      const to = from + n * STRIDE;
      if (to > table.length) {
        const grown = new Int32Array(Math.min(MAX_FRAME_INTS, Math.max(to, 2 * table.length)));
        grown.set(table.subarray(0, from));
        table = grown;
      }
      table.fill(0, from, to);
      code[d] = k;
      pending[d] = 0;
      base[d + 1] = to;
    },
    close(d: number) {
      pending[d] = 0;
    },
    decl(d: number, slot: number, addr: number, size: number, kind: number) {
      const k = code[d];
      if (k < 0 || !isInt(slot) || slot < 0 || slot >= slots[k]) return this.refuse();
      if (!isInt(kind) || kind < 0 || kind > KIND.double) return this.refuse();
      // A type stage 1 doesn't show (the compiler's answer for a struct, a pointer, a long double...).
      if (kind === KIND.other) return;
      if (!isInt(size) || !sizeFits(kind, size)) return this.refuse();
      const m = mem();
      if (!isInt(addr) || addr <= 0 || !m || addr + size > m.byteLength) return this.refuse();
      const b = base[d] + slot * STRIDE;
      const meta = size | (kind << 8);
      const again = table[b] === addr && table[b + 1] === meta;
      const f = flags[k][slot];
      if (!again) table[b + 2] &= ~SHOWN; // another variable now: its value is recorded afresh
      // A new lifetime starts "not set yet" if it was declared without a value; a for loop's own
      // variable, registered at every test, is still the same one.
      if (!again || !(f & VAR_LOOP)) table[b + 2] = (table[b + 2] & ~SET) | (f & VAR_UNSET ? 0 : SET);
      table[b] = addr;
      table[b + 1] = meta;
    },
    /** The values at frame d's line event (pair `event`, line `line`). */
    sample(d: number, event: number, line: number) {
      const k = code[d];
      if (stopped || k < 0) return;
      // Python's limit: values for the first VALUE_STEPS events (the page marks the rest unknown).
      if (event >= VALUE_STEPS) {
        stopped = true;
        return;
      }
      const n = slots[k];
      // Room for this event's every record, or the values stop here.
      if (used + n * RECORD_INTS > VALUES_POOL) {
        stopped = true;
        Atomics.store(head, 1, event);
        return;
      }
      Atomics.store(head, 3, ++events);
      const [scope, writes, before] = rowOf(k, line);
      const setNow = pending[d] | before;
      pending[d] = writes;
      const m = mem();
      const b0 = base[d];
      for (let s = 0; s < n; s++) {
        const b = b0 + s * STRIDE;
        if ((setNow >>> s) & 1) table[b + 2] |= SET;
        const addr = table[b];
        const meta = table[b + 1];
        const size = meta & 0xff;
        const state = table[b + 2];
        if ((scope >>> s) & 1 && addr > 0 && m && addr + size <= m.byteLength) {
          const lo = size === 1 ? m.getUint8(addr) : size === 2 ? m.getUint16(addr, true) : m.getInt32(addr, true);
          const hi = size === 8 ? m.getInt32(addr + 4, true) : 0;
          const unset = !(state & SET);
          if (state & SHOWN && table[b + 3] === lo && table[b + 4] === hi && !!(state & SHOWN_UNSET) === unset) continue;
          const words = [event, s | (size << 8) | ((meta >> 8) << 16) | ((unset ? 1 : 0) << 24), lo];
          if (size === 8) words.push(hi);
          record(words);
          table[b + 2] = (state & SET) | SHOWN | (unset ? SHOWN_UNSET : 0);
          table[b + 3] = lo;
          table[b + 4] = hi;
        } else if (state & SHOWN) {
          record([event, s]);
          table[b + 2] = state & ~(SHOWN | SHOWN_UNSET);
        }
      }
    },
  };
}

/**
 * Binds the step imports into an import object made by cpp-wasi.ts importObject (which binds every
 * import a module declares, unknown ones to ENOSYS): only the three names, and decl for a run with
 * values, only if declared.
 */
export function bindStepsImports(imports: WebAssembly.Imports, host: StepsImports, values = false): void {
  const table = (imports as Record<string, Record<string, unknown> | undefined>).execflow;
  if (!table) return;
  for (const name of values ? (["line", "enter", "leave", "decl"] as const) : (["line", "enter", "leave"] as const)) {
    if (Object.prototype.hasOwnProperty.call(table, name)) table[name] = host[name];
  }
}

/**
 * The page's reading of the buffer (after the run ended, trapped, or was stopped): a RunTrace with
 * the rewritten file's codes, or undefined when nothing in it is usable. Every number is checked
 * again: a pair with a call or line out of range is dropped. With `values` (a run with values: its
 * buffer and the rewrite's table), the variables' records become the trace's values (readValues);
 * values that don't check out drop only the values.
 */
export function readStepsTrace(buffer: SharedArrayBuffer | ArrayBuffer, codes: RunTrace["codes"], lines: number, values?: ValuesSetup | null): RunTrace | undefined {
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
  /** Each pair's index among the kept ones (-1: dropped), for the values' records. */
  const rawIndex = new Int32Array(pairs).fill(-1);
  for (let i = 0; i + 1 < eventsIn.length; i += 2) {
    const serial = eventsIn[i];
    const value = eventsIn[i + 1];
    if (!(serial >= 0 && serial < callCount && ok[serial])) continue;
    if (!(value === -1 || value === -2 || (value >= 1 && value <= lines))) continue;
    rawIndex[i / 2] = kept.length / 2;
    kept.push(serial, value);
  }
  const trace: RunTrace = { codes, calls: callsIn, events: Int32Array.from(kept), partial: Atomics.load(head, 2) === 1 };
  const map = values ? checkValuesMap(values.map, codes.length, lines) : null;
  const read = map && values ? readValues(values.buffer, map, trace, rawIndex) : undefined;
  return checkTrace(read ? { ...trace, values: read } : trace);
}
