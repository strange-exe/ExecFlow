import { describe, expect, it } from "vitest";
import { labelInName, nameWords } from "./label-in-name";

describe("label in name (WCAG 2.5.3, as axe 4.14 reads it)", () => {
  it("compares words, ignoring case, punctuation, symbols and parentheses", () => {
    expect(nameWords("Run the open file, Ctrl Enter")).toEqual(["run", "the", "open", "file", "ctrl", "enter"]);
    expect(nameWords("Problems 2 (1 error, 1 note)")).toEqual(["problems", "2"]);
    expect(nameWords(`Start${String.fromCodePoint(0xd7)}1`)).toEqual(["start", "1"]);
  });

  it("passes when the shown words sit side by side in the name", () => {
    expect(labelInName("Problems 1", "Problems 1 (1 error)")).toBe(true);
    expect(labelInName("main.c", "main.c")).toBe(true);
    expect(labelInName("", "anything")).toBe(true);
  });

  it("fails on the cases axe 4.14 flagged: words run together, a word missing, or words apart", () => {
    expect(labelInName("Run the open fileCtrlEnter", "Run the open file, Ctrl Enter")).toBe(false);
    expect(labelInName("Search or run a command Ctrl P", "Search or run a command")).toBe(false);
    expect(labelInName("b.py src open now", "b.py, in src, open now")).toBe(false);
    expect(labelInName("py b.py", "b.py")).toBe(false);
    expect(labelInName("Start 1", "Start. Ran 1 time.")).toBe(false);
  });
});
