// A run's memory use, as the run header shows it beside the run time.
//
// C and C++: the program's WebAssembly memory at exit. That memory only ever grows, so its size at
// the end is the most the program used (in 64 KiB pages), measured against the linker's 256 MB cap.
// Python: the interpreter's memory, which the program shares with Python itself and which stays
// warm between runs, so the figure is "Python's" and is worded that way, against its own cap.

import type { RunMemory } from "./types";

const MB = 1024 * 1024;

/**
 * A worker's figure, kept only when it can be true: a whole number of bytes, above zero and no
 * more than the limit. A worker runs the user's program, so what it posts is checked like input.
 */
export function checkMemory(bytes: unknown, limitBytes: number, shared = false): RunMemory | undefined {
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0) return undefined;
  if (!Number.isSafeInteger(limitBytes) || limitBytes <= 0 || bytes > limitBytes) return undefined;
  return shared ? { peakBytes: bytes, limitBytes, shared: true } : { peakBytes: bytes, limitBytes };
}

/** Megabytes, rounded down so a figure under the limit never reads as the limit; one decimal under 10. */
function megabytes(bytes: number): string {
  const mb = bytes / MB;
  return mb < 10 ? (Math.floor(mb * 10) / 10).toFixed(1) : String(Math.floor(mb));
}

/** "peak memory 1.1 MB of 256 MB", or for Python "Python used 48 MB of 512 MB". */
export function memoryWords(memory: RunMemory): string {
  const of = `${megabytes(memory.peakBytes)} MB of ${Math.round(memory.limitBytes / MB)} MB`;
  return memory.shared ? `Python used ${of}` : `peak memory ${of}`;
}
