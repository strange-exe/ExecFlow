import { describe, expect, it } from "vitest";
import {
  capLines, capNote, INPUT_CHAR_CAP, INPUT_LINE_CAP, lineLength, linesOf, OUTPUT_CHAR_CAP, OUTPUT_LINE_CAP, RUN_HEADING, RUN_STALE, runMissing, runSheet,
  sheetLineCount, type Piece, type RunFacts, type SheetLine,
} from "./run-sheet";

const cp = (n: number) => String.fromCodePoint(n);
const out = (text: string): Piece => ({ stream: "stdout", text });
const err = (text: string): Piece => ({ stream: "stderr", text });
/** A line's text, pieces joined. */
const joined = (line: SheetLine) => line.map((p) => p.text).join("");
const numbered = (n: number, from = 1) => Array.from({ length: n }, (_, i): SheetLine => [out(`line ${from + i}`)]);

const FACTS: RunFacts = { log: [], stdin: "", args: "", code: "print(1)\n", result: "Finished, ran in 4 ms", when: "17 Dec 2026, 14:05" };

describe("the log as printed lines", () => {
  it("splits at each line feed, keeps blank lines inside, and makes no empty line after a final line feed", () => {
    const lines = linesOf([out("Name: "), { stream: "echo", text: "Ada\n" }, out("Hello, Ada\n\nbye"), err("oops\n")]);
    expect(lines.map(joined)).toEqual(["Name: Ada", "Hello, Ada", "", "byeoops"]);
    // Each line keeps where its pieces came from, in order.
    expect(lines[0].map((p) => p.stream)).toEqual(["stdout", "echo"]);
    expect(lines[3]).toEqual([out("bye"), err("oops")]);
    expect(linesOf([out("a\n"), { stream: "echo", text: "\n" }]).map(joined)).toEqual(["a", ""]);
  });

  it("joins pieces of one stream and weight on a line, and drops empty ones", () => {
    expect(linesOf([out("ab"), out(""), out("c"), { stream: "stderr", text: "x", strong: true }, err("y")])).toEqual([
      [out("abc"), { stream: "stderr", text: "x", strong: true }, err("y")],
    ]);
  });

  it("is nothing for no output, or only line feeds' worth", () => {
    expect(linesOf([])).toEqual([]);
    expect(linesOf([out("")])).toEqual([]);
    expect(linesOf([out("\n")])).toEqual([[]]);
  });

  it("is text the sheet can't be made to lie with: a direction override and invisible characters print as visible tags, markup stays characters", () => {
    const rlo = cp(0x202e);
    const lines = linesOf([out(`<img src=x onerror=alert(1)>${rlo}cod.exe${cp(0x200b)}\n`), err(`bell${cp(7)}${cp(0x2066)}\n`)]);
    expect(lines.map(joined)).toEqual(["<img src=x onerror=alert(1)>[U+202E]cod.exe[U+200B]", "bell[U+0007][U+2066]"]);
    for (const line of lines) for (const p of line) expect(p.text).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    // Tabs are kept (the page's tab size draws them); a carriage return stays as the Output panel has it.
    expect(linesOf([out("a\tb\r\n")]).map(joined)).toEqual(["a\tb\r"]);
  });

  it("counts a line's length in characters (a pair of surrogates is one)", () => {
    expect(lineLength([out("ab"), err(cp(0x1f600))])).toBe(3);
  });
});

describe("long output is cut in a defined way", () => {
  it("keeps the last lines of the output, at most the cap, and says how many were left out", () => {
    const c = capLines(numbered(1234), "end", OUTPUT_LINE_CAP, OUTPUT_CHAR_CAP);
    expect(c).toMatchObject({ total: 1234, leftOut: 734, byChars: false, cut: false });
    expect(c.lines.map(joined)).toEqual(numbered(500, 735).map(joined));
    expect(capNote(c, "end", "the output", OUTPUT_LINE_CAP, OUTPUT_CHAR_CAP)).toBe(
      "Only the last 500 of the 1,234 lines of the output are printed: the first 734 are left out.",
    );
  });

  it("leaves output within the caps whole, with no sentence", () => {
    const c = capLines(numbered(OUTPUT_LINE_CAP), "end", OUTPUT_LINE_CAP, OUTPUT_CHAR_CAP);
    expect(c).toMatchObject({ total: 500, leftOut: 0, byChars: false, cut: false });
    expect(c.lines).toHaveLength(500);
    expect(capNote(c, "end", "the output", OUTPUT_LINE_CAP, OUTPUT_CHAR_CAP)).toBeNull();
  });

  it("keeps at most the character cap, from the end: a line that crosses it keeps its end", () => {
    // 10 lines of 10,000 characters: the last 4 fit exactly, so nothing is cut mid-line.
    const wide = Array.from({ length: 10 }, (_, i): SheetLine => [out(String(i).repeat(10_000))]);
    const even = capLines(wide, "end", OUTPUT_LINE_CAP, OUTPUT_CHAR_CAP);
    expect(even).toMatchObject({ total: 10, leftOut: 6, byChars: true, cut: false });
    expect(even.lines.map((l) => joined(l)[0])).toEqual(["6", "7", "8", "9"]);
    expect(capNote(even, "end", "the output", OUTPUT_LINE_CAP, OUTPUT_CHAR_CAP)).toBe(
      "Only the last 40,000 characters of the output are printed: the first 6 lines are left out.",
    );
    // Lines of 15,000: the third from the end keeps its last 10,000 characters.
    const wider = Array.from({ length: 5 }, (_, i): SheetLine => [out("a".repeat(5_000) + String(i).repeat(10_000))]);
    const cut = capLines(wider, "end", OUTPUT_LINE_CAP, OUTPUT_CHAR_CAP);
    expect(cut).toMatchObject({ total: 5, leftOut: 2, byChars: true, cut: true });
    expect(cut.lines.map(joined)).toEqual(["2".repeat(10_000), "a".repeat(5_000) + "3".repeat(10_000), "a".repeat(5_000) + "4".repeat(10_000)]);
    expect(cut.lines.reduce((n, l) => n + lineLength(l), 0)).toBe(OUTPUT_CHAR_CAP);
    expect(capNote(cut, "end", "the output", OUTPUT_LINE_CAP, OUTPUT_CHAR_CAP)).toBe(
      "Only the last 40,000 characters of the output are printed: the first 2 lines and the start of line 3 are left out.",
    );
    // One line longer than the cap: its end is kept.
    const one = capLines([[out("x".repeat(50_000) + "END")]], "end", OUTPUT_LINE_CAP, OUTPUT_CHAR_CAP);
    expect(one).toMatchObject({ total: 1, leftOut: 0, cut: true });
    expect(joined(one.lines[0])).toHaveLength(OUTPUT_CHAR_CAP);
    expect(joined(one.lines[0]).endsWith("END")).toBe(true);
    expect(capNote(one, "end", "the output", OUTPUT_LINE_CAP, OUTPUT_CHAR_CAP)).toBe(
      "Only the last 40,000 characters of the output are printed: the start of line 1 is left out.",
    );
  });

  it("cuts a crossing line between pieces as well as inside one, never inside a character", () => {
    const line: SheetLine = [out("ab"), err(`c${cp(0x1f600)}d`)];
    const c = capLines([line], "end", 10, 3);
    expect(c.lines).toEqual([[err(`c${cp(0x1f600)}d`)]]);
    const head = capLines([line], "start", 10, 3);
    expect(head.lines).toEqual([[out("ab"), err("c")]]);
    expect(capLines([line], "end", 10, 2).lines).toEqual([[err(`${cp(0x1f600)}d`)]]);
  });

  it("keeps the first lines of the input (it is read from the start), and says what was left out at the end", () => {
    const c = capLines(numbered(250), "start", INPUT_LINE_CAP, INPUT_CHAR_CAP);
    expect(c).toMatchObject({ total: 250, leftOut: 50, byChars: false, cut: false });
    expect(c.lines.map(joined)).toEqual(numbered(200).map(joined));
    expect(capNote(c, "start", "the input given before the run", INPUT_LINE_CAP, INPUT_CHAR_CAP)).toBe(
      "Only the first 200 of the 250 lines of the input given before the run are printed: the last 50 are left out.",
    );
    const wide = capLines([[out("a".repeat(6_000))], [out("b".repeat(6_000))], [out("c")]], "start", INPUT_LINE_CAP, INPUT_CHAR_CAP);
    expect(wide).toMatchObject({ total: 3, leftOut: 1, byChars: true, cut: true });
    expect(wide.lines.map(joined)).toEqual(["a".repeat(6_000), "b".repeat(4_000)]);
    expect(capNote(wide, "start", "the typed input", INPUT_LINE_CAP, INPUT_CHAR_CAP)).toBe(
      "Only the first 10,000 characters of the typed input are printed: the end of line 2 and the 1 line after it are left out.",
    );
    const single = capLines([[out("a".repeat(6_000))], [out("b".repeat(6_000))]], "start", INPUT_LINE_CAP, INPUT_CHAR_CAP);
    expect(capNote(single, "start", "the typed input", INPUT_LINE_CAP, INPUT_CHAR_CAP)).toBe(
      "Only the first 10,000 characters of the typed input are printed: the end of line 2 is left out.",
    );
    const exact = capLines([[out("a".repeat(10_000))], [out("b")], [out("c")]], "start", INPUT_LINE_CAP, INPUT_CHAR_CAP);
    expect(capNote(exact, "start", "the typed input", INPUT_LINE_CAP, INPUT_CHAR_CAP)).toBe(
      "Only the first 10,000 characters of the typed input are printed: the last 2 lines are left out.",
    );
  });

  it("the caps keep a sheet printable: about 9 pages of output and 4 of each input at 58 lines a page", () => {
    expect([OUTPUT_LINE_CAP, OUTPUT_CHAR_CAP, INPUT_LINE_CAP, INPUT_CHAR_CAP]).toEqual([500, 40_000, 200, 10_000]);
  });
});

describe("the sheet of one file's last run", () => {
  it("has a heading and plain sentences for a file without a run", () => {
    expect(RUN_HEADING).toBe("Output of the last run");
    expect(runMissing("not-run")).toBe("No output: this file hasn't been run since ExecFlow was opened.");
    expect(runMissing("language")).toBe("No output: only .py, .c and .cpp files run.");
  });

  it("lists the arguments, the input given first and what was typed (in order), the output as the panel showed it, then the result with its date and time", () => {
    const log: Piece[] = [
      out("How many? "), { stream: "echo", text: "3\n" },
      out("Name: "), { stream: "echo", text: "Ada\n" },
      out("Hi Ada\n"),
      err("Traceback (most recent call last):\n"), { stream: "stderr", text: "ValueError: bad", strong: true }, err("\n"),
      { stream: "note", text: "The build had 1 warning: see Problems.\n" },
      { stream: "end", text: "(end of input)\n" },
    ];
    const blocks = runSheet({ ...FACTS, log, stdin: "5\n7\n", args: 'a "b c"', result: "Exited with code 1, ran in 4 ms" }, FACTS.code);
    expect(blocks).toEqual([
      { kind: "part", text: "Command-line arguments" },
      { kind: "lines", part: "args", lines: [[{ stream: "text", text: 'a "b c"' }]] },
      { kind: "part", text: "Input" },
      { kind: "sentence", text: "Given before the run (the Input box):" },
      { kind: "lines", part: "given", lines: [[{ stream: "text", text: "5" }], [{ stream: "text", text: "7" }]] },
      { kind: "sentence", text: "Typed while it ran, in order:" },
      { kind: "lines", part: "typed", lines: [[{ stream: "echo", text: "3" }], [{ stream: "echo", text: "Ada" }], [{ stream: "end", text: "(end of input)" }]] },
      { kind: "part", text: "Output" },
      { kind: "sentence", text: "Lines with a bar at the left hold error output (stderr). Typed input is bold and underlined. ExecFlow's own notes are in italics." },
      { kind: "lines", part: "output", lines: linesOf(log) },
      { kind: "result", text: "Result: Exited with code 1, ran in 4 ms. Run on 17 Dec 2026, 14:05." },
    ]);
    expect(sheetLineCount(blocks)).toBe(1 + 2 + 3 + linesOf(log).length);
  });

  it("says so when there was no input or no output, and names in the legend only what the output holds", () => {
    expect(runSheet({ ...FACTS }, FACTS.code)).toEqual([
      { kind: "part", text: "Input" },
      { kind: "sentence", text: "No input was given." },
      { kind: "part", text: "Output" },
      { kind: "sentence", text: "The program printed nothing." },
      { kind: "result", text: "Result: Finished, ran in 4 ms. Run on 17 Dec 2026, 14:05." },
    ]);
    const plain = runSheet({ ...FACTS, log: [out("1\n2\n")] }, FACTS.code);
    expect(plain.filter((b) => b.kind === "sentence").map((b) => b.text)).toEqual(["No input was given."]);
    const errOnly = runSheet({ ...FACTS, log: [err("x\n")] }, FACTS.code);
    expect(errOnly.find((b) => b.kind === "sentence" && b.text.startsWith("Lines"))).toEqual({ kind: "sentence", text: "Lines with a bar at the left hold error output (stderr)." });
    // "(end of input)" alone is ExecFlow's word, in italics, not typed input.
    const ended = runSheet({ ...FACTS, log: [out("Number: "), { stream: "end", text: "(end of input)\n" }] }, FACTS.code);
    expect(ended.filter((b) => b.kind === "sentence").map((b) => b.text)).toEqual(["Typed while it ran, in order:", "ExecFlow's own notes are in italics."]);
  });

  it("says in one plain sentence, first, when the code has changed since the run", () => {
    const blocks = runSheet({ ...FACTS, log: [out("1\n")] }, "print(2)\n");
    expect(RUN_STALE).toBe("The code has changed since this run, so this output is from an earlier version of the file.");
    expect(blocks[0]).toEqual({ kind: "sentence", text: RUN_STALE });
    expect(runSheet({ ...FACTS, log: [out("1\n")] }, FACTS.code).some((b) => b.kind === "sentence" && b.text === RUN_STALE)).toBe(false);
  });

  it("cuts long output to its last lines, with the sentence before them, and long input to its first", () => {
    const log = Array.from({ length: 600 }, (_, i) => out(`${i + 1}\n`));
    const blocks = runSheet({ ...FACTS, log, stdin: Array.from({ length: 300 }, (_, i) => `${i}\n`).join("") }, FACTS.code);
    const lines = blocks.filter((b) => b.kind === "lines");
    expect(lines.map((b) => [b.part, b.lines.length])).toEqual([["given", 200], ["output", 500]]);
    const output = lines[1];
    expect(joined(output.lines[0])).toBe("101");
    expect(joined(output.lines[499])).toBe("600");
    const sentences = blocks.filter((b) => b.kind === "sentence").map((b) => b.text);
    expect(sentences).toContain("Only the first 200 of the 300 lines of the input given before the run are printed: the last 100 are left out.");
    expect(sentences).toContain("Only the last 500 of the 600 lines of the output are printed: the first 100 are left out.");
    // The output's sentence comes right before its lines.
    const at = blocks.findIndex((b) => b.kind === "lines" && b.part === "output");
    expect(blocks[at - 1]).toEqual({ kind: "sentence", text: "Only the last 500 of the 600 lines of the output are printed: the first 100 are left out." });
  });

  it("makes the arguments and the result words safe text too (they can quote a file name)", () => {
    const rlo = cp(0x202e);
    const blocks = runSheet({ ...FACTS, args: `x${rlo}y`, result: `Couldn't run: ${rlo}gpj.exe` }, FACTS.code);
    expect(blocks[1]).toEqual({ kind: "lines", part: "args", lines: [[{ stream: "text", text: "x[U+202E]y" }]] });
    expect(blocks.at(-1)).toEqual({ kind: "result", text: "Result: Couldn't run: [U+202E]gpj.exe. Run on 17 Dec 2026, 14:05." });
  });
});
