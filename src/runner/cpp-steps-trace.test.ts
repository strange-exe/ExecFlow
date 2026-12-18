// The host side of a C/C++ run with steps (cpp-steps-trace.ts), without a compiler: the imports are
// called the way an untrusted program could call them, with any numbers, and the page's reading of
// the buffer is checked against what was accepted. The compiled-program versions of these checks
// (a real program calling the imports with garbage) are in cpp-steps.test.ts.
import { describe, expect, it } from "vitest";
import type { RunTrace } from "../core/types";
import { MAX_TRACE_CALLS, TRACE_STEPS } from "./run-trace";
import { bindStepsImports, createStepsHost, MAX_STEPS_DEPTH, readStepsTrace, STEPS_BYTES, type StepsInfo } from "./cpp-steps-trace";

const CODES: RunTrace["codes"] = [
  { name: "main", line: 3 },
  { name: "helper", line: 12 },
  { name: "square", line: 20, untraced: true },
];
const INFO: StepsInfo = { codes: 3, untraced: [2], lines: 30 };

function setup(info = INFO) {
  const buffer = new ArrayBuffer(STEPS_BYTES);
  const host = createStepsHost(buffer, info);
  const read = () => readStepsTrace(buffer, CODES, info.lines)!;
  const refused = () => new Int32Array(buffer, 0, 4)[3];
  return { buffer, host, read, refused };
}

const pairs = (t: RunTrace) => Array.from({ length: t.events.length / 2 }, (_, i) => [t.events[2 * i], t.events[2 * i + 1]]);

describe("run with steps: the trace host", () => {
  it("records calls, lines and returns in order, as the page reads them", () => {
    const { host, read, refused } = setup();
    expect(host.enter(0)).toBe(1);
    expect(host.line(4)).toBe(1);
    expect(host.enter(1)).toBe(1);
    expect(host.line(13)).toBe(1);
    expect(host.leave(-1)).toBe(0);
    expect(host.line(5)).toBe(1);
    expect(host.enter(1)).toBe(1);
    expect(host.leave(-2)).toBe(0);
    expect(host.leave(-1)).toBe(0);
    const t = read();
    expect(Array.from(t.calls)).toEqual([0, 1, 1]);
    expect(pairs(t)).toEqual([[0, 4], [1, 13], [1, -1], [0, 5], [2, -2], [0, -1]]);
    expect(t.partial).toBe(false);
    expect(t.codes).toEqual(CODES);
    expect(refused()).toBe(0);
  });

  it("refuses every call that is out of range or out of turn, and never throws", () => {
    const { host, read, refused } = setup();
    // Before any call: nothing to attach a line to.
    expect(host.line(4)).toBe(1);
    expect(host.leave(-1)).toBe(0);
    // Codes out of range, not integers, untraced.
    for (const k of [-1, 3, 999, 2 ** 30, 1.5, NaN, Infinity, 2]) expect(host.enter(k)).toBe(0);
    expect(host.enter("0" as unknown as number)).toBe(0);
    expect(host.enter(0)).toBe(1);
    // Lines out of range or not integers.
    for (const l of [-5, 0, 31, 2_000_000_000, 4.5, NaN]) expect(host.line(l)).toBe(1);
    // leave() with anything but -1 or -2.
    for (const how of [0, 1, 7, -3, NaN]) expect(host.leave(how)).toBe(0);
    expect(host.line(30)).toBe(1);
    expect(host.leave(-1)).toBe(0);
    // More leaves than enters.
    for (let i = 0; i < 1000; i++) host.leave(-1);
    const t = read();
    expect(Array.from(t.calls)).toEqual([0]);
    expect(pairs(t)).toEqual([[0, 30], [0, -1]]);
    expect(refused()).toBe(2 + 9 + 6 + 5 + 1000);
  });

  it(`stops at ${TRACE_STEPS.toLocaleString("en-US")} line events, marks the trace partial and tells the program to stop calling`, () => {
    const { host, read } = setup();
    host.enter(0);
    let accepted = 0;
    for (let i = 0; i < TRACE_STEPS + 500; i++) if (host.line(4 + (i % 3)) === 1) accepted++;
    expect(accepted).toBe(TRACE_STEPS);
    // Once full, every import is a no-op.
    expect(host.enter(1)).toBe(0);
    expect(host.leave(-1)).toBe(0);
    const t = read();
    expect(t.partial).toBe(true);
    expect(t.events.length / 2).toBe(TRACE_STEPS);
    expect(Array.from(t.calls)).toEqual([0]);
  });

  it(`keeps at most ${MAX_TRACE_CALLS.toLocaleString("en-US")} calls; later frames stay balanced but untraced`, () => {
    const { host, read } = setup();
    host.enter(0);
    for (let i = 0; i < MAX_TRACE_CALLS + 100; i++) {
      host.enter(1);
      host.leave(-1);
    }
    // main is still the open frame: its line is recorded after all those calls.
    host.line(7);
    host.leave(-1);
    const t = read();
    expect(t.calls.length).toBe(MAX_TRACE_CALLS);
    const p = pairs(t);
    expect(p.at(-2)).toEqual([0, 7]);
    expect(p.at(-1)).toEqual([0, -1]);
  });

  it(`counts frames deeper than ${MAX_STEPS_DEPTH.toLocaleString("en-US")} without tracing them, and unwinds back to the traced ones`, () => {
    const { host, read } = setup();
    host.enter(0);
    for (let i = 0; i < MAX_STEPS_DEPTH + 50; i++) host.enter(1);
    host.line(13); // too deep: refused
    for (let i = 0; i < MAX_STEPS_DEPTH + 50; i++) host.leave(-1);
    host.line(6);
    host.leave(-1);
    const t = read();
    expect(t.calls.length).toBe(MAX_STEPS_DEPTH);
    const p = pairs(t);
    expect(p.filter(([, v]) => v === 13)).toEqual([]);
    expect(p.at(-2)).toEqual([0, 6]);
    expect(p.at(-1)).toEqual([0, -1]);
  });

  it("the page checks the buffer again: counts, calls and pairs written by anyone are clamped or dropped", () => {
    const { buffer, host, read } = setup();
    host.enter(0);
    host.line(4);
    host.enter(1);
    host.line(13);
    const head = new Int32Array(buffer, 0, 4);
    const events = new Int32Array(buffer, 16, 8);
    // Tamper: a pair naming a call that doesn't exist, a line past the end, a code out of range.
    events[4] = 7;
    events[5] = 4;
    events[6] = 0;
    events[7] = 999;
    head[0] = 4;
    const calls = new Int32Array(buffer, 4 * (4 + 2 * (TRACE_STEPS + MAX_TRACE_CALLS)), 3);
    calls[1] = 2; // the untraced code: its events are dropped too
    const t = read();
    expect(pairs(t)).toEqual([[0, 4]]);
    // Head counts out of range read as the limits (or nothing), never as more.
    head[0] = -5;
    head[1] = 2 ** 31 - 1;
    const t2 = read();
    expect(t2.events.length).toBe(0);
    expect(t2.calls.length).toBe(MAX_TRACE_CALLS);
    expect(readStepsTrace(new ArrayBuffer(16), CODES, 30)).toBeUndefined();
  });

  it("binds only the three step imports, and only when the program declares them", () => {
    const { host } = setup();
    const declared: WebAssembly.Imports = { execflow: { line: () => 0, enter: () => 0 }, env: { line: () => 0 } };
    bindStepsImports(declared, host);
    expect(declared.execflow.line).toBe(host.line);
    expect(declared.execflow.enter).toBe(host.enter);
    expect("leave" in declared.execflow).toBe(false);
    expect(declared.env.line).not.toBe(host.line);
    const none: WebAssembly.Imports = { env: {} };
    bindStepsImports(none, host);
    expect(none).toEqual({ env: {} });
  });
});
