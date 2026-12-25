// Number words shared by the page and the workers, kept free of the DOM (the worker build has none):
// ui/dom.ts re-exports them for the page's code.

/** "41 ms" under a second, "1.3 s" from one. */
export function formatMs(ms: number): string {
  return ms < 1000 ? `${Math.max(0, Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`;
}
