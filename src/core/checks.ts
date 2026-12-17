// Practice checks (test cases) for one program file, kept as an ordinary workspace file beside it:
// `sum.py` keeps its cases in `sum.py.cases.json`. Being a plain file, the cases sync to GitHub,
// go into a zip export and travel with the code like any other file, and a person can read them.
// The file is untrusted when read (it may come from a pull, an import or a hand edit), so it is
// checked strictly: a size cap, a case cap, string lengths, arguments that split; fields it doesn't
// know are ignored; anything else wrong is one plain sentence, and nothing in it is ever run.
//
// The form (version 1):
//   {
//     "version": 1,
//     "cases": [
//       { "name": "Two numbers", "input": "3\n4\n", "args": "", "expected": "7\n" }
//     ]
//   }
// "input" is the text the program reads (stdin), "args" the command-line arguments as typed in
// the Arguments field (split the same way: runner/run-args.ts), "expected" the output the program
// should print. "input" and "args" may be left out (empty).

import { MAX_ARGS_CHARS, parseArgs } from "../runner/run-args";
import { MAX_CASE_TEXT } from "./cases-path";

export { CASES_SUFFIX, casesPathFor, MAX_CASE_TEXT, sourceOfCases } from "./cases-path";

/** One practice check: what the program gets, and what it should print. */
export interface CheckCase {
  name: string;
  /** The text the program reads from standard input. */
  input: string;
  /** Command-line arguments as typed (run-args.ts parseArgs splits them). */
  args: string;
  /** What the program should print on standard output. */
  expected: string;
}

export const CASES_VERSION = 1;
/** At most this many cases per file. */
export const MAX_CASES = 50;
/** At most this many bytes (UTF-8) in a cases file: well inside a workspace file's 1 MiB. */
export const MAX_CASES_FILE_BYTES = 512 * 1024;
/** A case's name: 1 to this many characters. */
export const MAX_CASE_NAME = 80;

export type ParsedCases = { ok: true; cases: CheckCase[] } | { ok: false; reason: string };

const count = (n: number) => n.toLocaleString("en");
const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A case's name as it is kept: trimmed, line breaks and tabs made spaces. */
export function cleanCaseName(name: string): string {
  return name.replace(/[\t\n\r]+/g, " ").trim();
}

/** Why a case can't be kept, or null when it can. `which`: "Case 3" (in a file) or "This case". */
export function caseProblem(c: CheckCase, which = "This case"): string | null {
  const name = cleanCaseName(c.name);
  if (!name) return `${which} has no name.`;
  if (Array.from(name).length > MAX_CASE_NAME) return `${which}'s name is longer than ${MAX_CASE_NAME} characters.`;
  if (c.input.length > MAX_CASE_TEXT) return `${which}'s input is longer than ${count(MAX_CASE_TEXT)} characters.`;
  if (c.expected.length > MAX_CASE_TEXT) return `${which}'s expected output is longer than ${count(MAX_CASE_TEXT)} characters.`;
  if (Array.from(c.args).length > MAX_ARGS_CHARS) return `${which}'s arguments are longer than ${count(MAX_ARGS_CHARS)} characters.`;
  const args = parseArgs(c.args);
  if (!args.ok) return `${which}'s arguments can't be split: ${args.reason}`;
  return null;
}

/**
 * Reads a cases file. Strict: the whole file is refused with one sentence when anything in it is
 * wrong (so a damaged file is never half-used or written over); fields it doesn't know are ignored.
 */
export function parseCases(text: string, fileName = "The cases file"): ParsedCases {
  const bytes = utf8Bytes(text);
  if (bytes > MAX_CASES_FILE_BYTES) {
    return { ok: false, reason: `${fileName} is ${count(Math.ceil(bytes / 1024))} KB; the limit is ${count(MAX_CASES_FILE_BYTES / 1024)} KB.` };
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, reason: `${fileName} isn't valid JSON, so its cases can't be read.` };
  }
  if (!isRecord(data)) return { ok: false, reason: `${fileName} should hold an object with "version" and "cases".` };
  if (data.version !== CASES_VERSION) {
    return typeof data.version === "number" && data.version > CASES_VERSION
      ? { ok: false, reason: `${fileName} was made by a newer ExecFlow (version ${count(data.version)}); this one reads version ${CASES_VERSION}.` }
      : { ok: false, reason: `${fileName} has no "version": 1, so it isn't a cases file this version reads.` };
  }
  if (!Array.isArray(data.cases)) return { ok: false, reason: `${fileName} has no "cases" list.` };
  if (data.cases.length > MAX_CASES) return { ok: false, reason: `${fileName} has ${count(data.cases.length)} cases; the limit is ${MAX_CASES}.` };
  const cases: CheckCase[] = [];
  for (const [i, raw] of data.cases.entries()) {
    const which = `Case ${i + 1}`;
    if (!isRecord(raw)) return { ok: false, reason: `${which} in ${fileName} isn't an object.` };
    for (const key of ["name", "input", "args", "expected"] as const) {
      const value = raw[key];
      const optional = key === "input" || key === "args";
      if (value === undefined && optional) continue;
      if (typeof value !== "string") return { ok: false, reason: `${which} in ${fileName} needs "${key}" as text.` };
    }
    const c: CheckCase = {
      name: cleanCaseName(raw.name as string),
      input: (raw.input as string | undefined) ?? "",
      args: (raw.args as string | undefined) ?? "",
      expected: raw.expected as string,
    };
    const problem = caseProblem(c, which);
    if (problem) return { ok: false, reason: problem };
    cases.push(c);
  }
  return { ok: true, cases };
}

/**
 * Characters written escaped in the file, so it stays plain, safe text: controls, format
 * characters (direction marks among them), line and paragraph separators and lone surrogates. The
 * workspace refuses files holding direction controls, so a case with one could not be saved as it is.
 */
const ESCAPED = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu;
const BACKSLASH = String.fromCharCode(92);

/** The file's text for `cases`: indented JSON, one field per line, ending with a newline. */
export function serializeCases(cases: readonly CheckCase[]): string {
  const data = { version: CASES_VERSION, cases: cases.map((c) => ({ name: cleanCaseName(c.name), input: c.input, args: c.args, expected: c.expected })) };
  // JSON.stringify escapes C0 controls and lone surrogates already; the rest are escaped here. They
  // can only stand inside string values (the keys are this file's own), where an escape is valid JSON.
  // A character past U+FFFF (a tag character) is written as its two UTF-16 halves, as JSON spells it.
  const unit = (u: number) => `${BACKSLASH}u${u.toString(16).padStart(4, "0")}`;
  // The line breaks between fields are the indentation's own (inside a string one is escaped already).
  const json = JSON.stringify(data, null, 2).replace(ESCAPED, (c) => (c === "\n" ? c : Array.from({ length: c.length }, (_, i) => unit(c.charCodeAt(i))).join("")));
  return `${json}\n`;
}

/** A name for a new case that no case has yet: "Case 1", "Case 2", ... */
export function nextCaseName(cases: readonly CheckCase[], stem = "Case"): string {
  const taken = new Set(cases.map((c) => c.name));
  for (let n = cases.length + 1; ; n++) if (!taken.has(`${stem} ${n}`)) return `${stem} ${n}`;
}
