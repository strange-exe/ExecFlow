// The interrupt flag Python polls (Stop, Ctrl+C and the limits), made safe against a lost Stop.
//
// The page asks a running program to stop by storing a signal number (2, SIGINT) in one shared
// byte; Python, busy in its worker, polls it. Pyodide 314.0.7 polls in two separate steps
// (_Py_CheckEmscriptenSignals_Helper in pyodide.asm.mjs):
//     let result = buffer[0]; buffer[0] = 0; return result;
// A Stop stored between the two is erased unseen: the read found 0 and the write puts 0 over the
// 2. A tight loop polls millions of times a second, so about one Stop in fifty went that way; the
// program ran on, was killed with its interpreter after GRACE_MS, and a console session lost its
// names ("The input didn't respond to the interrupt").
//
// Pyodide only ever reads index 0 and writes 0 to it (the helper above, and checkInterrupt, which
// reads without clearing), so it is given this object in place of the shared array: a read
// remembers what it saw, and the write that follows clears the flag only if it still holds that
// value (one atomic compare-and-exchange). A Stop that arrives in between stays for the next poll.

/** What Pyodide's setInterruptBuffer gets for `shared` (the page's one-byte interrupt flag). */
export function interruptBuffer(shared: Uint8Array): Uint8Array {
  let seen = 0;
  const flag = {
    get 0(): number {
      seen = Atomics.load(shared, 0);
      return seen;
    },
    set 0(value: number) {
      if (value === 0) Atomics.compareExchange(shared, 0, seen, 0);
      else Atomics.store(shared, 0, value);
    },
  };
  return flag as unknown as Uint8Array;
}
