// How a practice check compares the program's output with the expected output (checks.ts).
//
// The rule: output passes when it matches the expected output line by line, exactly, except for
// three kinds of whitespace that a student can't see and a lab sheet doesn't mean: Windows line
// endings (CRLF), spaces and tabs at the end of a line, and one newline at the very end. Each one
// that differs is still named in words, so nothing is hidden. Anything else counts, spaces inside
// a line and at its start included; for a failure, whitespace-only, blank-line and letter-case
// differences are named in words too, because they are the ones a student can't spot by eye.
//
// The diff is a longest-common-subsequence over lines, written here (no dependency): the matching
// start and end are skipped first, so a long output with one changed line costs almost nothing.
// When what is left is still too big (MAX_DIFF_CELLS), the lines are lined up by number instead,
// and the view says so.

export const COMPARE_RULE =
  "A case passes when your output matches the expected output line by line; spaces and tabs at the end of a line, Windows line endings (CRLF) and one final newline don't count.";

/** At most this many cells (lines of one side times lines of the other) for the exact diff. */
export const MAX_DIFF_CELLS = 1_000_000;

/** Spaces, tabs and a carriage return at a line's end (a loop: no regular expression on untrusted text). */
function stripEnd(line: string): string {
  let end = line.length;
  while (end > 0) {
    const c = line.charCodeAt(end - 1);
    if (c === 32 || c === 9 || c === 13) end--;
    else break;
  }
  return end === line.length ? line : line.slice(0, end);
}

/** The lines as printed: CRLF made LF and one final newline dropped, the line ends kept. */
function rawLines(text: string): string[] {
  let t = text.replace(/\r\n/g, "\n");
  if (t.endsWith("\n")) t = t.slice(0, -1);
  return t === "" ? [] : t.split("\n");
}

/** Output as the rule compares it: lines without CRLF, without spaces or tabs at their ends, without one final newline. */
export function outputLines(text: string): string[] {
  return rawLines(text).map(stripEnd);
}

/** "1", "1 and 2", "1, 2 and 3", "1, 2, 3 and 4 more". */
function joinNumbers(nums: readonly number[]): string {
  if (nums.length <= 1) return nums.join("");
  if (nums.length <= 3) return `${nums.slice(0, -1).join(", ")} and ${nums[nums.length - 1]}`;
  return `${nums.slice(0, 3).join(", ")} and ${nums.length - 3} more`;
}
const lineWords = (nums: readonly number[], verb: [string, string]) => (nums.length === 1 ? `Line ${nums[0]} ${verb[0]}` : `Lines ${joinNumbers(nums)} ${verb[1]}`);

export interface Comparison {
  pass: boolean;
  /** Whitespace differences the rule ignores, each in words (shown with a pass too). */
  ignored: string[];
  /** For a failure: what kind of difference it is, when it is one a student can't see. */
  hints: string[];
  /** The two outputs as the rule compares them (outputLines). */
  expected: string[];
  actual: string[];
}

export function compareOutput(expectedText: string, actualText: string): Comparison {
  const expected = outputLines(expectedText);
  const actual = outputLines(actualText);
  const pass = expected.length === actual.length && expected.every((line, i) => line === actual[i]);
  const ignored: string[] = [];
  const crlf = (t: string) => t.includes("\r\n");
  if (crlf(actualText) && !crlf(expectedText)) ignored.push("Your output uses Windows line endings (CRLF); the expected output uses LF.");
  else if (crlf(expectedText) && !crlf(actualText)) ignored.push("The expected output uses Windows line endings (CRLF); your output uses LF.");
  const endsLine = (t: string) => t.replace(/\r\n/g, "\n").endsWith("\n");
  if (endsLine(expectedText) && !endsLine(actualText)) ignored.push("Your output has no newline at its end; the expected output has one.");
  else if (!endsLine(expectedText) && endsLine(actualText)) ignored.push("Your output ends with a newline; the expected output doesn't.");
  const rawE = rawLines(expectedText);
  const rawA = rawLines(actualText);
  const trailing: number[] = [];
  for (let i = 0; i < Math.min(rawE.length, rawA.length); i++) {
    if (rawE[i] !== rawA[i] && stripEnd(rawE[i]) === stripEnd(rawA[i])) trailing.push(i + 1);
  }
  if (trailing.length === 1) ignored.push(`Spaces or tabs at the end of line ${trailing[0]} differ.`);
  else if (trailing.length > 1) ignored.push(`Spaces or tabs at the end of ${trailing.length} lines differ (lines ${joinNumbers(trailing)}).`);
  return { pass, ignored, hints: pass ? [] : hintsFor(expected, actual), expected, actual };
}

/** The differences a student can't see by eye, in words (only for outputs that differ). */
function hintsFor(expected: readonly string[], actual: readonly string[]): string[] {
  const filled = (lines: readonly string[]) => lines.filter((l) => l !== "");
  const e = filled(expected);
  const a = filled(actual);
  if (e.length === a.length && e.every((l, i) => l === a[i])) {
    const more = actual.length - expected.length;
    if (more > 0) return [`Only blank lines differ: your output has ${more} more.`];
    if (more < 0) return [`Only blank lines differ: your output has ${-more} fewer.`];
    return ["Only blank lines differ: they are in other places."];
  }
  if (expected.length !== actual.length) return [];
  const squash = (l: string) => l.replace(/[ \t]/g, "");
  const spaces: number[] = [];
  const letters: number[] = [];
  expected.forEach((line, i) => {
    const other = actual[i];
    if (line === other) return;
    if (squash(line) === squash(other)) spaces.push(i + 1);
    else if (line.toLowerCase() === other.toLowerCase()) letters.push(i + 1);
  });
  const hints: string[] = [];
  if (spaces.length) hints.push(`${lineWords(spaces, ["differs", "differ"])} only in spaces or tabs inside the line or at its start.`);
  if (letters.length) hints.push(`${lineWords(letters, ["differs", "differ"])} only in upper and lower case.`);
  return hints;
}

/**
 * One line of the diff: in both outputs ("same"), only in the expected output, or only in the
 * program's. `line` counts from 1 in its own output (the expected one for "same"; `other` is its
 * number in the program's).
 */
export interface DiffRow {
  kind: "same" | "expected" | "actual";
  text: string;
  line: number;
  other?: number;
}

/**
 * The line diff of `a` (expected) and `b` (the program's). `lined`: the outputs were too big for
 * the exact diff past their shared start and end, so they are lined up by line number there.
 */
export function diffLines(a: readonly string[], b: readonly string[], cap = MAX_DIFF_CELLS): { rows: DiffRow[]; lined: boolean } {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const rows: DiffRow[] = [];
  const same = (i: number, j: number) => rows.push({ kind: "same", text: a[i], line: i + 1, other: j + 1 });
  for (let i = 0; i < start; i++) same(i, i);
  const n = endA - start;
  const m = endB - start;
  let lined = false;
  if (n * m <= cap) {
    // lcs[i * (m + 1) + j]: the longest common run of a[start + i..endA) and b[start + j..endB).
    // n * m <= cap keeps the shorter side at most 1,000 lines, so 16 bits hold every length.
    const w = m + 1;
    const lcs = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = a[start + i] === b[start + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        same(start + i, start + j);
        i++;
        j++;
      } else if (i < n && (j >= m || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
        rows.push({ kind: "expected", text: a[start + i], line: start + i + 1 });
        i++;
      } else {
        rows.push({ kind: "actual", text: b[start + j], line: start + j + 1 });
        j++;
      }
    }
  } else {
    lined = true;
    for (let k = 0; k < Math.max(n, m); k++) {
      const i = start + k;
      if (k < n && k < m && a[i] === b[i]) same(i, i);
      else {
        if (k < n) rows.push({ kind: "expected", text: a[i], line: i + 1 });
        if (k < m) rows.push({ kind: "actual", text: b[i], line: i + 1 });
      }
    }
  }
  for (let k = 0; k < a.length - endA; k++) same(endA + k, endB + k);
  return { rows, lined };
}

export type DiffItem = DiffRow | { kind: "gap"; count: number };

/**
 * What the view draws: each change with `context` matching lines around it, longer matching runs
 * folded into one "N matching lines" gap, and at most `maxRows` lines (`more`: lines left out).
 */
export function diffView(rows: readonly DiffRow[], context = 2, maxRows = 200): { items: DiffItem[]; more: number } {
  const keep = new Uint8Array(rows.length);
  rows.forEach((r, i) => {
    if (r.kind === "same") return;
    for (let k = Math.max(0, i - context); k <= Math.min(rows.length - 1, i + context); k++) keep[k] = 1;
  });
  const items: DiffItem[] = [];
  let shown = 0;
  let more = 0;
  let gap = 0;
  rows.forEach((r, i) => {
    if (!keep[i]) {
      gap++;
      return;
    }
    if (shown >= maxRows) {
      more++;
      return;
    }
    if (gap) items.push({ kind: "gap", count: gap });
    gap = 0;
    items.push(r);
    shown++;
  });
  if (gap && shown < maxRows) items.push({ kind: "gap", count: gap });
  return { items, more };
}
