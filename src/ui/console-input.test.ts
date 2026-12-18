import { describe, expect, it } from "vitest";
import { ConsoleHistory, echoText, installAttempt, nextIndent, toPush } from "./console-input";

describe("the console's input", () => {
  it("continues a block with the last line's indentation, one level deeper after a colon", () => {
    expect(nextIndent("def f():")).toBe("    ");
    expect(nextIndent("def f():\n    if x:")).toBe("        ");
    expect(nextIndent("def f():\n    return 1")).toBe("    ");
    expect(nextIndent("x = [1,")).toBe("");
    expect(nextIndent("for i in r:  # loop")).toBe("    ");
    expect(nextIndent("\tif x:")).toBe("\t    ");
  });

  it("a last line of spaces only ends the block, as an empty line does in Python's REPL", () => {
    expect(toPush("def f():\n    return 1\n    ")).toBe("def f():\n    return 1\n");
    expect(toPush("x = 1")).toBe("x = 1");
    expect(toPush("  ")).toBe("");
  });

  it("echoes an input with Python's prompts", () => {
    expect(echoText("1 + 1")).toBe(">>> 1 + 1\n");
    expect(echoText("def f():\n    return 1\n")).toBe(">>> def f():\n...     return 1\n... \n");
  });

  it("knows a try at installing a package, and nothing else", () => {
    for (const s of ["pip install numpy", "!pip install requests", "%pip install x", "pip3 install x", "python -m pip install x", "import micropip", "from micropip import install", "await micropip.install('x')"]) {
      expect(installAttempt(s), s).toBe(true);
    }
    for (const s of ["pipe = 1", "import pip_helper", "print('pip install')", "x = 1", "# pip install x"]) {
      expect(installAttempt(s), s).toBe(false);
    }
  });

  it("history: Up goes back through this session's inputs, Down forward to what was being typed", () => {
    const h = new ConsoleHistory();
    expect(h.up("draft")).toBeNull();
    h.add("a = 1");
    h.add("b = 2");
    h.add("b = 2"); // a repeat of the last is kept once
    h.add("   "); // blank inputs are not kept
    expect(h.up("draft")).toBe("b = 2");
    expect(h.up("b = 2")).toBe("a = 1");
    expect(h.up("a = 1")).toBeNull();
    expect(h.down("a = 1")).toBe("b = 2");
    expect(h.down("b = 2")).toBe("draft");
    expect(h.down("draft")).toBeNull();
    // A new input ends the walk.
    h.add("c = 3");
    expect(h.up("")).toBe("c = 3");
  });

  it("history keeps at most 500 inputs", () => {
    const h = new ConsoleHistory();
    for (let i = 0; i < 600; i++) h.add(`x = ${i}`);
    let n = 0;
    let at: string | null = "";
    while ((at = h.up(at ?? "")) !== null) n++;
    expect(n).toBe(500);
  });
});
