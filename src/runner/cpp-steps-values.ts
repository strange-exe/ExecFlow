// Variable values for a C/C++ run with steps (stage 1 of the design study's approach A2): asked for
// on its own, on top of "Run with steps". The rewrite (cpp-steps-rewrite.ts) puts a call after each
// declaration of a scalar local, and at a function's start for each scalar parameter, that tells the
// host the variable's address, size and kind (the kind comes from the compiler: _Generic in C,
// overloads in C++, so a typedef or `auto` can't be guessed wrong). The host (cpp-steps-trace.ts)
// reads those bytes out of the program's memory at each line event, for the variables the rewrite
// says are in scope at that line, and keeps a raw record when one changed. This file has what both
// sides share, and the page's half: the check of the rewrite's table, the texts (made here, on the
// page, never in the program's worker) and the reading of the records into the TraceValues the
// stepper already shows for Python.
//
// Everything here reads numbers an untrusted program could have chosen (through the host): every
// count is clamped, every index checked, and a text is ASCII only (escapes for every other byte, and
// the one ellipsis), at most VALUE_TEXT code points. The stepper shows texts with textContent only.
import type { RunTrace, TraceValues } from "../core/types";
import { MAX_NAME, MAX_VALUE_DELTAS, MAX_VALUE_NAMES, MAX_VALUE_TEXTS, VALUE_BUDGET, VALUE_STEPS, VALUE_TEXT } from "./run-trace";

/** Variables registered per function at most (one bit each in a scope row). */
export const MAX_SLOTS = 32;
/** A variable's flags: declared without an initialiser, so "not set yet" until the code writes it. */
export const VAR_UNSET = 1;
/** A for loop's own variable: registered again at every test, which doesn't make it a new variable. */
export const VAR_LOOP = 2;
/** Scope rows a whole file may have (one per line with an event, per function). */
export const MAX_VALUE_ROWS = 200_000;

/** The kinds the compiler gives (decl's fourth argument); 0 is a type stage 1 doesn't show. */
export const KIND = { other: 0, signed: 1, unsigned: 2, char: 3, bool: 4, float: 5, double: 6 } as const;

/** Whether a variable of `kind` may be `size` bytes (wasm32: long is 4, long long 8). */
export function sizeFits(kind: number, size: number): boolean {
  switch (kind) {
    case KIND.signed:
    case KIND.unsigned:
      return size === 1 || size === 2 || size === 4 || size === 8;
    case KIND.char:
    case KIND.bool:
      return size === 1;
    case KIND.float:
      return size === 4;
    case KIND.double:
      return size === 8;
    default:
      return false;
  }
}

/**
 * What the rewrite tells the host and the page about a file's variables. Per code (RunTrace.codes
 * index): its variables by slot, and rows of four numbers [line, in scope, written, written before
 * the event], one row per line that has an event, in line order. The last three are bit sets of
 * slots: in scope at that line's event (of two with one name, the inner one); written by the
 * statement there (so set from the call's next event on); written before the event itself (a for
 * loop's init and update parts, which run before its test).
 */
export interface StepsValues {
  vars: { name: string; flags: number }[][];
  rows: number[][];
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isInt32 = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= -(2 ** 31) && n < 2 ** 31;

/**
 * The table, checked (it came through two workers): as many entries as `codes`, at most MAX_SLOTS
 * variables per code with identifier names and known flags, rows in line order inside 1..lines
 * whose bits name only existing slots. A fresh copy, or null when anything is off.
 */
export function checkValuesMap(raw: unknown, codes: number, lines: number): StepsValues | null {
  const map = raw as Partial<StepsValues> | null | undefined;
  if (!map || !Array.isArray(map.vars) || !Array.isArray(map.rows) || map.vars.length !== codes || map.rows.length !== codes) return null;
  const vars: StepsValues["vars"] = [];
  for (const list of map.vars as unknown[]) {
    if (!Array.isArray(list) || list.length > MAX_SLOTS) return null;
    const out: StepsValues["vars"][number] = [];
    for (const v of list as { name?: unknown; flags?: unknown }[]) {
      if (typeof v?.name !== "string" || v.name.length > MAX_NAME || !IDENTIFIER.test(v.name)) return null;
      if (!isInt32(v.flags) || v.flags < 0 || v.flags > (VAR_UNSET | VAR_LOOP)) return null;
      out.push({ name: v.name, flags: v.flags });
    }
    vars.push(out);
  }
  const rows: number[][] = [];
  let total = 0;
  for (const [k, list] of (map.rows as unknown[]).entries()) {
    if (!Array.isArray(list) || list.length % 4 !== 0) return null;
    total += list.length / 4;
    if (total > MAX_VALUE_ROWS) return null;
    const n = vars[k].length;
    let last = 0;
    for (let i = 0; i < list.length; i += 4) {
      const [line, ...masks] = list.slice(i, i + 4) as unknown[];
      if (!isInt32(line) || line <= last || line > lines) return null;
      last = line;
      for (const m of masks) if (!isInt32(m) || (n < 32 && (m >>> 0) >>> n !== 0)) return null;
    }
    rows.push((list as number[]).slice());
  }
  return { vars, rows };
}

// ---------------------------------------------------------------- the records (host -> page)
// Int32 layout of the values buffer: [0] record ints written, [1] the event the pool ran out at (-1:
// it didn't), [2] decl calls refused, [3] events with values; then the records, in event order:
//   [event, slot | size << 8 | kind << 16 | unset << 24, low 32 bits, (high 32 bits when size is 8)]
//   [event, slot]  (size 0): the variable left the scope, or its block ended
// `event` is the pair index in the steps buffer of the line event the values are read at.
export const VALUES_HEAD = 4;
/** Ints for records (2 MiB). */
export const VALUES_POOL = (2 * 1024 * 1024) / 4;
/** Bytes of a run's values buffer (about 2 MB; asked for only with values). */
export const VALUES_BYTES = 4 * (VALUES_HEAD + VALUES_POOL);
/** A record's ints at most (an 8-byte value). */
export const RECORD_INTS = 4;

/** A buffer for a run with values: shared when the page is cross-origin isolated (it survives terminate()). */
export function createValuesBuffer(): SharedArrayBuffer | null {
  return globalThis.crossOriginIsolated ? new SharedArrayBuffer(VALUES_BYTES) : null;
}

// ---------------------------------------------------------------- texts
const ELLIPSIS = String.fromCodePoint(0x2026);
/** Said after a variable declared without a value until the code has written it. */
export const NOT_SET = " (not set yet)";

const clip = (t: string) => (t.length > VALUE_TEXT ? t.slice(0, VALUE_TEXT - 1) + ELLIPSIS : t);

/** A char as C writes it: 'A', '\n', '\x07' (ASCII only). */
function charText(b: number): string {
  const named: Record<number, string> = { 0: "\\0", 7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r", 39: "\\'", 92: "\\\\" };
  if (named[b] !== undefined) return `'${named[b]}'`;
  return b >= 32 && b < 127 ? `'${String.fromCharCode(b)}'` : `'\\x${b.toString(16).padStart(2, "0")}'`;
}

/** A float or double the way Python writes one: shortest digits, ".0" on whole numbers, nan, inf. */
function floatText(x: number, single: boolean): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x < 0 ? "-inf" : "inf";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  // A float's shortest text: the fewest digits that read back as the same float.
  let v = x;
  if (single) {
    for (let p = 1; p <= 9; p++) {
      const t = Number(x.toPrecision(p));
      if (Math.fround(t) === x) {
        v = t;
        break;
      }
    }
  }
  const a = Math.abs(v);
  if (a >= 1e16 || a < 1e-4) {
    // 1e+16, 2.5e-05: Python's exponent has at least two digits.
    const [m, e] = v.toExponential().split("e");
    const sign = e.startsWith("-") ? "-" : "+";
    return `${m}e${sign}${e.replace(/^[+-]/, "").padStart(2, "0")}`;
  }
  const t = String(v);
  return /[.e]/.test(t) ? t : `${t}.0`;
}

/**
 * One value's text, from its raw bytes (`lo` and `hi` are the low and high 32 bits, little-endian).
 * ASCII only, at most VALUE_TEXT code points; `unset` adds " (not set yet)".
 */
export function valueText(kind: number, size: number, lo: number, hi: number, unset = false): string {
  let t: string;
  if (kind === KIND.signed || kind === KIND.unsigned) {
    if (size === 8) {
      const big = (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0);
      t = (kind === KIND.signed ? BigInt.asIntN(64, big) : big).toString();
    } else {
      const bits = 8 * size;
      const u = bits === 32 ? lo >>> 0 : lo & ((1 << bits) - 1);
      t = String(kind === KIND.signed && u >= 2 ** (bits - 1) ? u - 2 ** bits : u);
    }
  } else if (kind === KIND.char) {
    t = charText(lo & 0xff);
  } else if (kind === KIND.bool) {
    const b = lo & 0xff;
    // Only 0 and 1 are a bool; another byte is memory nobody set.
    t = b === 0 ? "false" : b === 1 ? "true" : `${b} (not a bool)`;
  } else {
    const view = new DataView(new ArrayBuffer(8));
    view.setInt32(0, lo, true);
    view.setInt32(4, hi, true);
    t = kind === KIND.float ? floatText(view.getFloat32(0, true), true) : floatText(view.getFloat64(0, true), false);
  }
  return clip(unset ? `${t}${NOT_SET}` : t);
}

// ---------------------------------------------------------------- the page's reading

/**
 * The values of a checked trace, from the records in `buffer`: per event, the change to each
 * variable's text for that event's call, as TraceValues (the shape Python's trace has). `rawIndex`
 * maps a pair index in the steps buffer to its index in `trace.events` (-1: the page dropped it).
 * Records are checked again (event order, slot of the call's own function, kind, size): reading
 * stops at the first one that doesn't fit, and values after it are marked unknown (`cut`), as are
 * those past VALUE_STEPS events or past VALUE_BUDGET (the limits Python's values have).
 */
export function readValues(buffer: SharedArrayBuffer | ArrayBuffer, map: StepsValues, trace: Pick<RunTrace, "calls" | "events">, rawIndex: Int32Array): TraceValues | undefined {
  if (buffer.byteLength < VALUES_BYTES) return undefined;
  const head = new Int32Array(buffer, 0, VALUES_HEAD);
  const used = Math.max(0, Math.min(Atomics.load(head, 0), VALUES_POOL));
  const poolCut = Atomics.load(head, 1);
  const words = new Int32Array(buffer, 4 * VALUES_HEAD, used).slice();
  const pairs = trace.events.length / 2;

  const names: string[] = [];
  const nameIndex = new Map<string, number>();
  const texts: string[] = [];
  const textIndex = new Map<string, number>();
  const deltas: number[] = [];
  let budget = 0;
  let cut: number | null = null;
  const cutAt = (at: number) => {
    if (at < pairs && (cut === null || at < cut)) cut = at;
  };
  // The first kept event at or after a raw pair index (the host's cut may name a dropped one).
  const keptFrom = (raw: number) => {
    for (let r = Math.max(0, raw); r < rawIndex.length; r++) if (rawIndex[r] >= 0) return rawIndex[r];
    return pairs;
  };
  // The host records the first VALUE_STEPS events of its own count (dropped ones included).
  if (rawIndex.length > VALUE_STEPS) cutAt(keptFrom(VALUE_STEPS));
  if (poolCut >= 0) cutAt(keptFrom(poolCut));

  /** Per call: each slot's text now, and the names shown after its last event. */
  const slotsOf = new Map<number, Map<number, string>>();
  const shownOf = new Map<number, Map<string, string>>();

  let w = 0;
  let lastRaw = -1;
  while (w < words.length) {
    const raw = words[w];
    // Records come in event order, and only for events the trace has.
    if (raw < lastRaw || raw < 0 || raw >= rawIndex.length) {
      cutAt(keptFrom(lastRaw + 1));
      break;
    }
    lastRaw = raw;
    const at = rawIndex[raw];
    const call = at >= 0 ? trace.events[2 * at] : -1;
    const code = call >= 0 && call < trace.calls.length ? trace.calls[call] : -1;
    const vars = code >= 0 ? map.vars[code] : undefined;
    // This event's records: applied to its call's slots, all or none.
    const slots = new Map(slotsOf.get(call) ?? []);
    let bad = !vars || at >= pairs || trace.events[2 * at + 1] < 1;
    for (; w < words.length && words[w] === raw; ) {
      const meta = words[w + 1];
      const slot = meta & 0xff;
      const size = (meta >>> 8) & 0xff;
      const kind = (meta >>> 16) & 0xff;
      const flags = meta >>> 24;
      const len = size === 0 ? 2 : size === 8 ? 4 : 3;
      if (w + len > words.length || !vars || slot >= vars.length || flags > 1 || (size === 0 ? meta !== slot : !sizeFits(kind, size))) {
        bad = true;
        break;
      }
      if (size === 0) slots.delete(slot);
      else slots.set(slot, valueText(kind, size, words[w + 2], size === 8 ? words[w + 3] : 0, flags === 1));
      w += len;
    }
    if (bad) {
      cutAt(at >= 0 ? at : keptFrom(raw));
      break;
    }
    if (cut !== null && at >= cut) break;
    // The names the call shows now: of two slots with one name, the later one (the inner block's).
    const shown = new Map<string, string>();
    for (const [slot, text] of [...slots].sort((a, b) => a[0] - b[0])) shown.set(vars![slot].name, text);
    const before = shownOf.get(call) ?? new Map<string, string>();
    const changes: [string, string | null][] = [];
    for (const [name, text] of shown) if (before.get(name) !== text) changes.push([name, text]);
    for (const name of before.keys()) if (!shown.has(name)) changes.push([name, null]);
    // Python's budget: name and text characters (+8 each) and 12 per change.
    let cost = 12 * changes.length;
    const newNames = new Set<string>();
    const newTexts = new Set<string>();
    for (const [name, text] of changes) {
      if (!nameIndex.has(name) && !newNames.has(name)) {
        newNames.add(name);
        cost += name.length + 8;
      }
      if (text !== null && !textIndex.has(text) && !newTexts.has(text)) {
        newTexts.add(text);
        cost += text.length + 8;
      }
    }
    if (budget + cost > VALUE_BUDGET || deltas.length / 3 + changes.length > MAX_VALUE_DELTAS ||
      names.length + newNames.size > MAX_VALUE_NAMES || texts.length + newTexts.size > MAX_VALUE_TEXTS) {
      cutAt(at);
      break;
    }
    budget += cost;
    for (const [name, text] of changes) {
      let n = nameIndex.get(name);
      if (n === undefined) nameIndex.set(name, (n = names.push(name) - 1));
      let t = -1;
      if (text !== null) {
        const known = textIndex.get(text);
        t = known ?? texts.push(text) - 1;
        if (known === undefined) textIndex.set(text, t);
      }
      deltas.push(at, n, t);
    }
    slotsOf.set(call, slots);
    shownOf.set(call, shown);
  }
  // Nothing at or after the cut is kept (deltas are in event order).
  const finalCut = cut as number | null;
  let keep = deltas.length;
  if (finalCut !== null) while (keep >= 3 && deltas[keep - 3] >= finalCut) keep -= 3;
  return { names, texts, deltas: Int32Array.from(deltas.slice(0, keep)), cut: finalCut };
}
