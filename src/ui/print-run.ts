// Save as PDF's "Output of the last run", the page side (core/run-sheet.ts has the rules). Part of
// the lazy print chunk: the workbench keeps only a RunRecord per file (in memory, never stored or
// synced), and everything that reads or prints it is here. The record's log is a copy of the Output
// panel's #console taken when the run finished, so the sheet prints exactly what the panel showed:
// its pieces carry data-stream ("stdout", "stderr", "echo" for a typed line, "note" for ExecFlow's
// own sentences) and the failed run's error line is wrapped in .err-last (ui/output.ts); the result
// is a copy of the header's #receipt (its stages, then peak memory: OutputView.resultCopy). The text reaches
// the page through text nodes only (dom.ts h(): nothing parses HTML), after shown(). Nothing here
// imports output.ts: a lazy chunk that did would split the run code out of the first visit's chunks.
import { detectLanguage } from "../core/languages";
import { nameOf } from "../core/paths";
import { RUN_HEADING, runMissing, runSheet, sheetLineCount, type Piece, type SheetBlock, type Stream } from "../core/run-sheet";
import { h } from "./dom";

/** A file's last finished run, as the workbench keeps it. */
export interface RunRecord {
  /** A copy of the Output panel's log (#console) when the run finished. */
  readonly log: Node;
  /** A copy of the run-log header's result (#receipt's stages, "Ran 4 ms, Exit 0", then peak memory), or null. */
  readonly receipt: Node | null;
  /** The Input box's text when Run was pressed. */
  readonly stdin: string;
  /** The arguments as the run-log header showed them ("" for none). */
  readonly args: string;
  /** The file's text that ran. */
  readonly code: string;
  /** When it finished (Date.now()). */
  readonly at: number;
}

const STREAMS: Readonly<Record<string, Stream>> = { stdout: "stdout", stderr: "stderr", echo: "echo", note: "note" };

/** The log's text in order, each piece with the stream the panel drew it as. Icons (a note's) carry no text. */
export function readLog(log: Node): Piece[] {
  const pieces: Piece[] = [];
  const walker = document.createTreeWalker(log, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest("svg")) continue;
    const holder = parent.closest<HTMLElement>("[data-stream]");
    let stream: Stream = STREAMS[holder?.dataset.stream ?? ""] ?? "stdout";
    if (stream === "echo" && holder!.classList.contains("end")) stream = "end";
    // A note is drawn as its icon, a space and its words: on paper, the words.
    const text = stream === "note" ? (node as Text).data.replace(/^ /, "") : (node as Text).data;
    pieces.push(parent.closest(".err-last") ? { stream, text, strong: true } : { stream, text });
  }
  return pieces;
}

/** The result as the run-log header showed it, its parts joined: "Ran 4 ms, Exit 1, peak memory 1.0 MB of 256 MB". */
export function resultWords(receipt: Node | null): string {
  const parts = receipt ? [...receipt.childNodes].map((n) => (n.textContent ?? "").trim()).filter(Boolean) : [];
  return parts.length ? parts.join(", ") : "Not known";
}

/** "17 Dec 2026, 14:05", as this browser's language writes a date and time. */
const runWhen = (at: number): string => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(at);

/** Classes of the pieces drawn apart from plain output (print.css). stderr is plain text on a row with a bar. */
const PIECE_CLASS: Partial<Record<Stream, string>> = { echo: "o-echo", end: "o-end", note: "o-note" };

function blockNode(b: SheetBlock): HTMLElement {
  switch (b.kind) {
    case "part":
      return h("h3", { class: "print-run-part" }, b.text);
    case "sentence":
      return h("p", { class: "print-run-note" }, b.text);
    case "result":
      return h("p", { class: "print-run-result" }, b.text);
    case "lines": {
      // The code's own rows (print.css .print-line, .print-c): monospace, wrapped with the continuation mark, never cut across pages.
      const rows = b.lines.map((line) => {
        const cell = h("td", { class: "print-c" });
        for (const p of line) {
          const cls = p.strong ? "o-strong" : PIECE_CLASS[p.stream];
          cell.append(cls ? h("span", { class: cls }, p.text) : document.createTextNode(p.text));
        }
        return h("tr", { class: "print-line", "data-err": line.some((p) => p.stream === "stderr") }, cell);
      });
      return h("table", { class: "print-table print-out", "data-part": b.part }, h("tbody", null, ...rows));
    }
  }
}

/**
 * The section printed after a file's code (and its flowcharts): its last run, or one sentence why
 * there is none. `code`: the file's text now. `lines`: the printed lines, for the PDF's line cap.
 */
export function runSection(record: RunRecord | null, path: string, code: string): { element: HTMLElement; lines: number } {
  const missing = (why: "not-run" | "language") => ({
    element: h("div", { class: "print-run", "data-run": why === "language" ? "language" : "none" }, h("p", { class: "print-run-missing" }, runMissing(why))),
    lines: 0,
  });
  if (!detectLanguage(nameOf(path))) return missing("language");
  if (!record) return missing("not-run");
  const blocks = runSheet({ log: readLog(record.log), stdin: record.stdin, args: record.args, code: record.code, result: resultWords(record.receipt), when: runWhen(record.at) }, code);
  const element = h("div", { class: "print-run", "data-run": record.code === code ? "current" : "stale" }, h("h2", { class: "print-run-title" }, RUN_HEADING), ...blocks.map(blockNode));
  return { element, lines: sheetLineCount(blocks) };
}
