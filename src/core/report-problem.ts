// "Report a problem..." (src/ui/report-dialog.ts): the few facts a bug report needs, as one block of
// text the student reads in full, copies, and pastes into a GitHub issue themselves. Nothing here
// sends anything. The set of facts is closed on purpose: ReportFacts names each one, reportLines
// reads exactly those properties (never every property of what it is given), and the tests pin the
// labels, so a later change can't quietly add a file name, code, output, a GitHub account, a token
// or anything of the workspace to what leaves the page on the student's say-so.
import { languageById } from "./languages";
import { tagUnshown } from "./safety";
import type { LanguageId } from "./types";

/** What the workbench lends the report, asked at the moment the dialog opens. */
export interface ReportFacts {
  /** The app's version (package.json, as the build injects it). */
  readonly version: string;
  /** navigator.userAgent: what the browser reports, and untrusted text. */
  readonly userAgent: string;
  /** The language of the open file; null with no file, or a file that is neither Python, C nor C++. */
  readonly language: LanguageId | null;
  /** The C/C++ runner's state (run.ts RuntimeState, as text): "not-loaded" until a C or C++ file is opened. */
  readonly cppState: string;
  /** Python's state, and whether it failed to start because it was never downloaded here and the device is offline. */
  readonly pythonState: string;
  readonly pythonNeedsOnline: boolean;
}

export interface ReportLine {
  readonly label: string;
  readonly value: string;
}

/** The labels of the lines, in order. A test pins this list: adding a fact means changing it on purpose. */
export const REPORT_LABELS = [
  "App version",
  "Browser and operating system (as the browser reports them)",
  "Language of the open file",
  "C/C++ pack",
  "Python",
] as const;

/** A browser's own string is capped (a real one is under 200 characters), so a long one can't fill the report. */
export const USER_AGENT_MAX = 300;

/** The browser's string on one line, its unshown characters tagged (it is untrusted text), and cut at USER_AGENT_MAX. */
export function userAgentLine(userAgent: string): string {
  const oneLine = tagUnshown(userAgent.replace(/\s+/g, " ").trim());
  if (!oneLine) return "not reported";
  return oneLine.length > USER_AGENT_MAX ? `${oneLine.slice(0, USER_AGENT_MAX)}...` : oneLine;
}

/** Whether the C/C++ pack (the compiler and C library, a one-time download) is on this device, as far as the runner's state shows. */
export function cppPackText(state: string): string {
  switch (state) {
    case "idle":
    case "booting":
    case "ready":
    case "running":
      return "downloaded";
    case "absent":
      return "not downloaded";
    case "downloading":
      return "downloading now";
    case "unsupported":
      return "not supported by this browser";
    case "failed":
      return "not known (it failed to start)";
    default:
      return "not known yet (no C or C++ file opened in this tab)";
  }
}

/** Whether Python (Pyodide, a one-time download) is on this device, as far as its state shows. */
export function pythonText(state: string, needsOnline: boolean): string {
  switch (state) {
    case "ready":
    case "running":
      return "downloaded";
    case "booting":
      return "starting now";
    case "failed":
      return needsOnline ? "not downloaded" : "not known (it failed to start)";
    default:
      return "not known yet (not started in this tab)";
  }
}

/** The report's lines: the closed set of facts, nothing else. */
export function reportLines(facts: ReportFacts): ReportLine[] {
  const values = [
    facts.version,
    userAgentLine(facts.userAgent),
    facts.language ? languageById(facts.language).label : "none",
    cppPackText(facts.cppState),
    pythonText(facts.pythonState, facts.pythonNeedsOnline),
  ];
  return REPORT_LABELS.map((label, i) => ({ label, value: values[i] }));
}

/** The text the dialog shows and Copy details copies: one "label: value" line per fact. */
export function reportText(facts: ReportFacts): string {
  return reportLines(facts).map((l) => `${l.label}: ${l.value}`).join("\n");
}

/** The one sentence under the details: why to look before pasting, and that nothing is sent from here. */
export const PUBLIC_NOTE = "GitHub issues are public, so don't paste private code, tokens or personal details into one, and nothing is sent until you post the issue yourself on GitHub.";
