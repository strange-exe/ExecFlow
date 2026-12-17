// Save as PDF's "Output of the last run" (.claude/design/pdf.md), the pure part. A lab sheet asks for
// the code, its flowchart and a sample run on paper: this turns a file's last finished run (kept in
// memory by the workbench and read from the Output panel by ui/print-run.ts) into the blocks printed
// after the file's code: the arguments, the input, the output as the panel showed it, and the result
// with its date and time. Program output is untrusted: every piece of text goes through shown()
// (core/safety.ts tagUnshown), so a direction override or an invisible character prints as a visible
// tag such as "[U+202E]" and the sheet can't be made to show something other than what ran; the
// page side puts it into text nodes only. Long output is cut in one defined way (capLines), with a
// sentence that says what was left out. Imported by the lazy print chunk only. Kept ASCII; no DOM
// types (the worker build type-checks src/core with the WebWorker library).
import { tagUnshown as shown } from "./safety";

/**
 * Where a piece of the log came from: the program's two streams, a line typed while it ran (echoed
 * after the program's prompt, as the Output panel shows it), "(end of input)", a sentence from
 * ExecFlow itself (a build's warnings, a skipped file), or plain text (the input given before the
 * run, the arguments).
 */
export type Stream = "stdout" | "stderr" | "echo" | "end" | "note" | "text";

export interface Piece {
  readonly stream: Stream;
  readonly text: string;
  /** A failed run's own error line: the danger colour at 600, on screen and on paper. */
  readonly strong?: boolean;
}

/** One printed line: its pieces in order (one line of the log can hold a prompt, what was typed, and stderr). */
export type SheetLine = readonly Piece[];

/**
 * The most output one file prints: its last 500 lines, and at most 40,000 characters of them. A
 * page holds about 58 lines of 9 pt code at a 13 pt pitch, and a wrapped line about 95 characters,
 * so the output never takes more than about 9 pages; the end is kept because the result and any
 * error are there.
 */
export const OUTPUT_LINE_CAP = 500;
export const OUTPUT_CHAR_CAP = 40_000;
/** Input is read from its start, so its first lines are kept: 200 lines, 10,000 characters (about 4 pages) each for the given and the typed. */
export const INPUT_LINE_CAP = 200;
export const INPUT_CHAR_CAP = 10_000;

/** The pieces as lines: split at each line feed, with no empty line after a final one. Text made safe with shown(). */
export function linesOf(pieces: readonly Piece[]): SheetLine[] {
  if (!pieces.some((p) => p.text)) return [];
  const lines: Piece[][] = [[]];
  for (const p of pieces) {
    p.text.split("\n").forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part) add(lines[lines.length - 1], { ...p, text: part });
    });
  }
  if (lines.length > 1 && !lines[lines.length - 1].length) lines.pop();
  return lines.map((line) => line.map((p) => ({ ...p, text: shown(p.text) })));
}

/** Adds a piece to a line, joined to the last one when it has the same stream and weight. */
function add(line: Piece[], p: Piece): void {
  const last = line[line.length - 1];
  if (last && last.stream === p.stream && Boolean(last.strong) === Boolean(p.strong)) line[line.length - 1] = { ...last, text: last.text + p.text };
  else line.push(p.strong ? p : { stream: p.stream, text: p.text });
}

/** A line's length in characters (code points). */
export const lineLength = (line: SheetLine): number => line.reduce((n, p) => n + [...p.text].length, 0);

export interface Capped {
  readonly lines: readonly SheetLine[];
  /** The lines before the cut. */
  readonly total: number;
  /** Whole lines left out. */
  readonly leftOut: number;
  /** The character cap ended it (else the line cap, or nothing). */
  readonly byChars: boolean;
  /** One line was kept in part: the first kept one (keeping the end) or the last (keeping the start). */
  readonly cut: boolean;
}

/**
 * At most `maxLines` lines and `maxChars` characters, from the `keep` end. The line that crosses
 * the character cap keeps the characters that fit, counted from that end (whole code points); a
 * line that would keep none is left out.
 */
export function capLines(lines: readonly SheetLine[], keep: "start" | "end", maxLines: number, maxChars: number): Capped {
  const order = keep === "end" ? [...lines].reverse() : lines;
  const kept: SheetLine[] = [];
  let chars = 0;
  let byChars = false;
  let cut = false;
  for (const line of order) {
    if (kept.length === maxLines) break;
    const n = lineLength(line);
    if (chars + n > maxChars) {
      byChars = true;
      const room = maxChars - chars;
      if (room > 0) {
        kept.push(cutLine(line, room, keep));
        cut = true;
      }
      break;
    }
    kept.push(line);
    chars += n;
  }
  if (keep === "end") kept.reverse();
  return { lines: kept, total: lines.length, leftOut: lines.length - kept.length, byChars, cut };
}

/** The first or last `room` characters of a line, its pieces kept apart. */
function cutLine(line: SheetLine, room: number, keep: "start" | "end"): SheetLine {
  const pieces = keep === "end" ? [...line].reverse() : [...line];
  const out: Piece[] = [];
  for (const p of pieces) {
    if (room <= 0) break;
    const chars = [...p.text];
    const take = Math.min(room, chars.length);
    const text = (keep === "end" ? chars.slice(chars.length - take) : chars.slice(0, take)).join("");
    out.push({ ...p, text });
    room -= take;
  }
  return keep === "end" ? out.reverse() : out;
}

const num = (n: number) => n.toLocaleString("en");
const lines = (n: number) => `${num(n)} ${n === 1 ? "line" : "lines"}`;
const are = (n: number) => (n === 1 ? "is" : "are");

/** What a cut left out, in one sentence (null when nothing was). `what`: "the output", "the typed input". */
export function capNote(c: Capped, keep: "start" | "end", what: string, maxLines: number, maxChars: number): string | null {
  if (!c.leftOut && !c.cut) return null;
  if (!c.byChars) {
    return keep === "end"
      ? `Only the last ${num(maxLines)} of the ${num(c.total)} lines of ${what} are printed: the first ${num(c.leftOut)} ${are(c.leftOut)} left out.`
      : `Only the first ${num(maxLines)} of the ${num(c.total)} lines of ${what} are printed: the last ${num(c.leftOut)} ${are(c.leftOut)} left out.`;
  }
  const head = `Only the ${keep === "end" ? "last" : "first"} ${num(maxChars)} characters of ${what} are printed: `;
  if (keep === "end") {
    if (!c.cut) return `${head}the first ${lines(c.leftOut)} ${are(c.leftOut)} left out.`;
    if (!c.leftOut) return `${head}the start of line 1 is left out.`;
    return `${head}the first ${lines(c.leftOut)} and the start of line ${num(c.leftOut + 1)} are left out.`;
  }
  if (!c.cut) return `${head}the last ${lines(c.leftOut)} ${are(c.leftOut)} left out.`;
  const at = `the end of line ${num(c.lines.length)}`;
  if (!c.leftOut) return `${head}${at} is left out.`;
  return `${head}${at} and the ${lines(c.leftOut)} after it are left out.`;
}

// ---------------------------------------------------------------- the sheet

/** A file's last run, as the print chunk hands it over. */
export interface RunFacts {
  /** The Output panel's log when the run finished, in order. */
  readonly log: readonly Piece[];
  /** The Input box's text when Run was pressed (given to the program first). */
  readonly stdin: string;
  /** The arguments as the run-log header showed them ("" for none). */
  readonly args: string;
  /** The file's text that ran. */
  readonly code: string;
  /** The result words, as the run-log header has them ("Exited with code 1, ran in 4 ms"). */
  readonly result: string;
  /** When the run finished, as the browser's language writes a date and time. */
  readonly when: string;
}

export type SheetBlock =
  /** A part's heading (h3, under the section's h2). */
  | { readonly kind: "part"; readonly text: string }
  | { readonly kind: "sentence"; readonly text: string }
  | { readonly kind: "lines"; readonly part: "args" | "given" | "typed" | "output"; readonly lines: readonly SheetLine[] }
  | { readonly kind: "result"; readonly text: string };

/** The section's heading (h2, as the flowcharts' names under the file's path). */
export const RUN_HEADING = "Output of the last run";

/** The file's code is not the code that ran. */
export const RUN_STALE = "The code has changed since this run, so this output is from an earlier version of the file.";

/** Why a file prints no run: it hasn't run this session, or it can't run. */
export function runMissing(why: "not-run" | "language"): string {
  return why === "language" ? "No output: only .py, .c and .cpp files run." : "No output: this file hasn't been run since ExecFlow was opened.";
}

/** The blocks of a file's last run; `currentCode`: the file's text now (an edit since the run makes it stale). */
export function runSheet(run: RunFacts, currentCode: string): SheetBlock[] {
  const blocks: SheetBlock[] = [];
  const sentence = (text: string | null) => text && blocks.push({ kind: "sentence", text });
  if (run.code !== currentCode) sentence(RUN_STALE);
  if (run.args) blocks.push({ kind: "part", text: "Command-line arguments" }, { kind: "lines", part: "args", lines: linesOf([{ stream: "text", text: run.args }]) });

  blocks.push({ kind: "part", text: "Input" });
  const given = linesOf([{ stream: "text", text: run.stdin }]);
  // Each line typed while it ran is echoed into the log once, in the order the program read it.
  const typed = linesOf(run.log.filter((p) => p.stream === "echo" || p.stream === "end"));
  if (!given.length && !typed.length) sentence("No input was given.");
  for (const [part, all, intro, what] of [
    ["given", given, "Given before the run (the Input box):", "the input given before the run"],
    ["typed", typed, "Typed while it ran, in order:", "the typed input"],
  ] as const) {
    if (!all.length) continue;
    const c = capLines(all, "start", INPUT_LINE_CAP, INPUT_CHAR_CAP);
    sentence(intro);
    sentence(capNote(c, "start", what, INPUT_LINE_CAP, INPUT_CHAR_CAP));
    blocks.push({ kind: "lines", part, lines: c.lines });
  }

  blocks.push({ kind: "part", text: "Output" });
  const output = linesOf(run.log);
  if (!output.length) sentence("The program printed nothing.");
  else {
    const c = capLines(output, "end", OUTPUT_LINE_CAP, OUTPUT_CHAR_CAP);
    const has = (streams: readonly Stream[]) => c.lines.some((l) => l.some((p) => streams.includes(p.stream)));
    // Never colour alone: a bar beside error output, weight and an underline on what was typed,
    // italics for ExecFlow's own words ("(end of input)" too, as the panel draws it).
    const legend = [
      has(["stderr"]) ? "Lines with a bar at the left hold error output (stderr)." : "",
      has(["echo"]) ? "Typed input is bold and underlined." : "",
      has(["note", "end"]) ? "ExecFlow's own notes are in italics." : "",
    ].filter(Boolean);
    sentence(legend.join(" "));
    sentence(capNote(c, "end", "the output", OUTPUT_LINE_CAP, OUTPUT_CHAR_CAP));
    blocks.push({ kind: "lines", part: "output", lines: c.lines });
  }
  blocks.push({ kind: "result", text: `Result: ${shown(run.result)}. Run on ${run.when}.` });
  return blocks;
}

/** The printed lines of a sheet (they count toward the PDF's line cap with the code). */
export const sheetLineCount = (blocks: readonly SheetBlock[]): number => blocks.reduce((n, b) => n + (b.kind === "lines" ? b.lines.length : 0), 0);
