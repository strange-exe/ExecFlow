// Where a program's practice checks are kept: an ordinary file beside it, `sum.py` keeping its cases
// in `sum.py.cases.json` (checks.ts reads and writes it). Apart from checks.ts so storage can make
// the file follow its program (a rename, a delete) without loading the checks' code on a first visit.

/** The file's suffix after the program file's own name. */
export const CASES_SUFFIX = ".cases.json";

/**
 * A case's input or expected output: at most this many characters each (here, not in checks.ts, so
 * the workbench can cap the last run it keeps for "Use the last run" without that chunk).
 */
export const MAX_CASE_TEXT = 64 * 1024;

/** Where the cases of `path` are kept. */
export function casesPathFor(path: string): string {
  return `${path}${CASES_SUFFIX}`;
}

/** The program file a cases file belongs to, or null when `path` isn't a cases file. */
export function sourceOfCases(path: string): string | null {
  if (!path.endsWith(CASES_SUFFIX)) return null;
  const source = path.slice(0, -CASES_SUFFIX.length);
  return source && !source.endsWith("/") ? source : null;
}
