// The split editor's state logic (split-pane.ts), run under Node with headless hosts: two panes,
// one file's single undo history, every edit reaching the manager (and so autosave) exactly once,
// and the other pane following diagnostics, run-step marks, renames, the lock and replaced text.
// What needs a real view (focus by pointer and keyboard, scroll, the divider) is in e2e/split-editor.spec.ts.

import { redo, undo } from "@codemirror/commands";
import { forEachDiagnostic } from "@codemirror/lint";
import type { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import type { ToolDiagnostic } from "../core/types";
import { EditorManager, type EditorHooks } from "./editor-manager";
import { fileConf } from "./extensions";
import { headlessHost } from "./host";
import { runStep } from "./run-step";
import { SplitPane } from "./split-pane";
import "./test-languages";

function setup(hooks: EditorHooks = {}) {
  const docs: string[] = [];
  const mgr = new EditorManager({ host: headlessHost(), hooks: { onDocChanged: (id, state) => docs.push(`${id}:${state.doc.toString()}`), ...hooks } });
  mgr.open("a", "a.py", "one\n");
  mgr.open("b", "b.py", "two\n", { activate: false });
  let lost = 0;
  const split = new SplitPane(mgr, headlessHost(), { lost: () => lost++ });
  return { mgr, split, docs, lost: () => lost };
}

const text = (state: EditorState) => state.doc.toString();
const type = (mgr: EditorManager, at: number, s: string) =>
  mgr.host.dispatch(mgr.host.state.update({ changes: { from: at, insert: s }, userEvent: "input.type" }));
const marks = (state: EditorState) => {
  const out: string[] = [];
  forEachDiagnostic(state, (d, from, to) => out.push(`${state.doc.sliceString(from, to)}|${d.message}`));
  return out;
};
const pyError = (line: number): ToolDiagnostic => ({ path: "a.py", line, col: 0, endLine: line, endCol: 3, unit: "utf16", base: 0, severity: "error", message: "bad", source: "python" });

describe("the same file on both sides", () => {
  it("opens with the active file in the other pane, as the other pane", () => {
    const { mgr, split } = setup();
    expect(split.otherId).toBe("a");
    expect(split.editorIndex).toBe(0);
    expect(mgr.host).toBe(split.hosts[0]);
    expect(text(split.hosts[1].state)).toBe("one\n");
  });

  it("shows an edit made on one side on the other, and the manager sees it once", () => {
    const { mgr, split, docs } = setup();
    type(mgr, 3, "!");
    expect(text(split.hosts[1].state)).toBe("one!\n");
    expect(docs).toEqual(["a:one!\n"]);
  });

  it("keeps one undo history: undo in the other side undoes what was typed in the first", () => {
    const { mgr, split, docs } = setup();
    type(mgr, 3, "!");
    expect(split.focusPane(1)).toBe(true);
    expect(mgr.host).toBe(split.hosts[1]);
    expect(mgr.activeId).toBe("a");
    expect(undo({ state: mgr.host.state, dispatch: (tr) => mgr.host.dispatch(tr) })).toBe(true);
    expect(text(split.hosts[0].state)).toBe("one\n");
    expect(text(split.hosts[1].state)).toBe("one\n");
    split.focusPane(0);
    expect(redo({ state: mgr.host.state, dispatch: (tr) => mgr.host.dispatch(tr) })).toBe(true);
    expect(text(split.hosts[1].state)).toBe("one!\n");
    expect(docs).toEqual(["a:one!\n", "a:one\n", "a:one!\n"]);
  });

  it("never loses or doubles an edit under fast typing from both sides", () => {
    const { mgr, split, docs } = setup();
    let expected = "one\n";
    for (let i = 0; i < 300; i++) {
      if (i % 7 === 0) split.focusPane(split.editorIndex === 0 ? 1 : 0);
      const ch = String.fromCodePoint(97 + (i % 26));
      const at = (i * 13) % (expected.length + 1);
      if (i % 5 === 0) {
        // Text dropped or pasted into the side that isn't the editor goes through it too.
        const other = split.hosts[split.editorIndex === 0 ? 1 : 0];
        other.dispatch(other.state.update({ changes: { from: at, insert: ch }, userEvent: "input.drop" }));
      } else type(mgr, at, ch);
      expected = expected.slice(0, at) + ch + expected.slice(at);
    }
    expect(text(split.hosts[0].state)).toBe(expected);
    expect(text(split.hosts[1].state)).toBe(expected);
    expect(mgr.text("a")).toBe(expected);
    expect(docs).toHaveLength(300);
    expect(docs.at(-1)).toBe(`a:${expected}`);
  });

  it("undoes an edit made in the other pane through the one history", () => {
    const { mgr, split } = setup();
    const other = split.hosts[1];
    other.dispatch(other.state.update({ changes: { from: 0, insert: ">" }, userEvent: "input.type" }));
    expect(mgr.text("a")).toBe(">one\n");
    expect(mgr.command("a", undo)).toBe(true);
    expect(text(other.state)).toBe("one\n");
  });

  it("shows diagnostics and run-step marks on both sides, mapped through later edits", () => {
    const { mgr, split } = setup();
    const ticket = mgr.beginBuild(["a"]);
    mgr.endBuild(ticket, [pyError(1)]);
    expect(marks(split.hosts[1].state)).toEqual(["one|bad"]);
    type(mgr, 0, "  ");
    expect(marks(split.hosts[1].state)).toEqual(["one|bad"]);
    mgr.showRunStep("a", { counts: new Map([[1, 2]]), now: 1 }, false);
    expect(split.hosts[1].state.field(runStep, false)).not.toBeNull();
    // A new pane built later (a swap) starts with them too.
    split.focusPane(1);
    expect(marks(split.hosts[0].state)).toEqual(["one|bad"]);
    expect(split.hosts[0].state.field(runStep, false)).not.toBeNull();
  });

  it("follows the lock and a rename", () => {
    const { mgr, split } = setup();
    mgr.setReadOnly(true);
    expect(split.hosts[1].state.readOnly).toBe(true);
    mgr.setReadOnly(false);
    expect(split.hosts[1].state.readOnly).toBe(false);
    mgr.rename("a", "a.c");
    expect(fileConf.get(split.hosts[1].state)).toBe(fileConf.get(mgr.host.state));
  });

  it("takes new text from outside (a pull) on both sides", () => {
    const { mgr, split } = setup();
    expect(mgr.replaceContent("a", "pulled\n")).toBe(true);
    expect(text(split.hosts[1].state)).toBe("pulled\n");
    type(mgr, 0, "x");
    expect(text(split.hosts[1].state)).toBe("xpulled\n");
  });
});

describe("two files", () => {
  it("keeps each file's own state, and the other pane follows edits to its file only", () => {
    const { mgr, split, docs } = setup();
    split.focusPane(1);
    mgr.activate("b"); // a tab chosen with the right side focused
    expect(mgr.activeId).toBe("b");
    expect(text(split.hosts[1].state)).toBe("two\n");
    expect(text(split.hosts[0].state)).toBe("one\n");
    expect(split.otherId).toBe("a");
    type(mgr, 0, "B");
    expect(text(split.hosts[0].state)).toBe("one\n");
    // Diagnostics or a check reach a file that isn't the editor's through apply(): its pane follows.
    mgr.apply("a", { changes: { from: 0, insert: "A" } });
    expect(text(split.hosts[0].state)).toBe("Aone\n");
    expect(docs).toEqual(["b:Btwo\n", "a:Aone\n"]);
  });

  it("moves the editor to the side that gets the focus, with that side's file, and keeps both histories", () => {
    const { mgr, split } = setup();
    split.focusPane(1);
    mgr.activate("b");
    type(mgr, 0, "B");
    split.focusPane(0);
    expect(mgr.activeId).toBe("a");
    expect(split.otherId).toBe("b");
    type(mgr, 0, "A");
    expect(text(split.hosts[1].state)).toBe("Btwo\n");
    expect(mgr.command("b", undo)).toBe(true);
    expect(text(split.hosts[1].state)).toBe("two\n");
    expect(mgr.text("a")).toBe("Aone\n");
  });

  it("keeps the other pane's file open: it is never dropped to save memory", () => {
    const mgr = new EditorManager({ host: headlessHost(), maxSessions: 2 });
    mgr.open("a", "a.py", "one\n");
    const split = new SplitPane(mgr, headlessHost(), { lost() {} });
    split.focusPane(1);
    mgr.open("b", "b.py", "two\n");
    mgr.open("c", "c.py", "three\n");
    expect(mgr.has("a")).toBe(true);
    expect(split.otherId).toBe("a");
  });

  it("says when the other pane's file closes", () => {
    const { mgr, split, lost } = setup();
    split.focusPane(1);
    mgr.activate("b");
    expect(mgr.close("a").closed).toBe(true);
    expect(lost()).toBe(1);
  });
});

describe("closing the split", () => {
  it("keeps the editor's file in the first pane, mid-edit, with its history, and stops following", () => {
    const { mgr, split, docs } = setup();
    split.focusPane(1);
    mgr.activate("b");
    type(mgr, 0, "B");
    split.close();
    expect(mgr.host).toBe(split.hosts[0]);
    expect(mgr.activeId).toBe("b");
    expect(text(mgr.host.state)).toBe("Btwo\n");
    expect(mgr.command("b", undo)).toBe(true);
    expect(mgr.text("b")).toBe("two\n");
    const gone = split.hosts[1].state;
    mgr.apply("a", { changes: { from: 0, insert: "A" } });
    expect(split.hosts[1].state, "the closed pane follows nothing").toBe(gone);
    expect(split.otherId).toBeNull();
    expect(docs).toEqual(["b:Btwo\n", "b:two\n", "a:Aone\n"]);
  });
});
