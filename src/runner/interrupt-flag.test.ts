import { describe, expect, it } from "vitest";
import { interruptBuffer } from "./interrupt-flag";

/** Pyodide's poll, as in pyodide.asm.mjs, with a step of the page's between its read and its write. */
function poll(buffer: Uint8Array, between = () => {}): number {
  const result = buffer[0];
  between();
  buffer[0] = 0;
  return result;
}

describe("the interrupt flag given to Pyodide", () => {
  const make = () => {
    const shared = new Uint8Array(new SharedArrayBuffer(1));
    return { shared, buffer: interruptBuffer(shared) };
  };

  it("a poll sees a Stop once and clears it", () => {
    const { shared, buffer } = make();
    expect(poll(buffer)).toBe(0);
    Atomics.store(shared, 0, 2);
    expect(poll(buffer)).toBe(2);
    expect(Atomics.load(shared, 0)).toBe(0);
    expect(poll(buffer)).toBe(0);
  });

  it("a Stop stored between a poll's read and its write is kept for the next poll", () => {
    const { shared, buffer } = make();
    expect(poll(buffer, () => Atomics.store(shared, 0, 2))).toBe(0);
    expect(Atomics.load(shared, 0)).toBe(2);
    expect(poll(buffer)).toBe(2);
    expect(Atomics.load(shared, 0)).toBe(0);
  });

  it("with the shared array itself, that Stop is lost (what Pyodide did before)", () => {
    const { shared } = make();
    expect(poll(shared, () => Atomics.store(shared, 0, 2))).toBe(0);
    expect(Atomics.load(shared, 0)).toBe(0);
  });

  it("a read alone (checkInterrupt) leaves the Stop in place", () => {
    const { shared, buffer } = make();
    Atomics.store(shared, 0, 2);
    expect(buffer[0]).toBe(2);
    expect(Atomics.load(shared, 0)).toBe(2);
    expect(poll(buffer)).toBe(2);
  });

  it("the page clearing the flag after an input is not undone by a poll", () => {
    const { shared, buffer } = make();
    Atomics.store(shared, 0, 2);
    expect(poll(buffer, () => Atomics.store(shared, 0, 0))).toBe(2);
    expect(Atomics.load(shared, 0)).toBe(0);
  });
});
