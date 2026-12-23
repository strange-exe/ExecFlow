import { describe, expect, it } from "vitest";
import { checkMemory, memoryWords } from "./run-memory";

const MB = 1024 * 1024;

describe("checkMemory: a worker's memory figure is only kept when it can be true", () => {
  it("keeps a whole number of bytes up to the limit", () => {
    expect(checkMemory(2 * MB, 256 * MB)).toEqual({ peakBytes: 2 * MB, limitBytes: 256 * MB });
    expect(checkMemory(256 * MB, 256 * MB)).toEqual({ peakBytes: 256 * MB, limitBytes: 256 * MB });
  });

  it("marks Python's figure as the interpreter's, not the program's alone", () => {
    expect(checkMemory(48 * MB, 512 * MB, true)).toEqual({ peakBytes: 48 * MB, limitBytes: 512 * MB, shared: true });
  });

  it("drops anything else: no number, not whole, not positive, over the limit, or no known limit", () => {
    for (const bad of [undefined, null, "2097152", Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1.5, 256 * MB + 1, {}, [2 * MB]]) {
      expect(checkMemory(bad, 256 * MB), String(bad)).toBeUndefined();
    }
    expect(checkMemory(2 * MB, 0)).toBeUndefined();
  });
});

describe("memoryWords: the run header's memory fact", () => {
  it("a C or C++ program: its peak, of its limit", () => {
    expect(memoryWords({ peakBytes: 1_179_648, limitBytes: 256 * MB })).toBe("peak memory 1.1 MB of 256 MB");
    expect(memoryWords({ peakBytes: 200 * MB + 1, limitBytes: 256 * MB })).toBe("peak memory 200 MB of 256 MB");
  });

  it("Python: says the figure is Python's own, which includes the interpreter", () => {
    expect(memoryWords({ peakBytes: 48 * MB, limitBytes: 512 * MB, shared: true })).toBe("Python used 48 MB of 512 MB");
  });

  it("never rounds a figure under the limit up to the limit", () => {
    expect(memoryWords({ peakBytes: 256 * MB - 65536, limitBytes: 256 * MB })).toBe("peak memory 255 MB of 256 MB");
  });
});
